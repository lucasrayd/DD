// ============================================================
// Geracao do PDF da ficha (cartao + blocos de detalhe)
// Extraido de site/js/pages/sheet.js sem alteracao de comportamento.
// ============================================================
import { ATRIBUTOS_KEYS, ATRIBUTOS_NOMES } from '../dados-classes.js';
import { baixarArquivo, bonusProficiencia, calcBonusPericia, calcCA, calcIntuicaoPassiva, calcInvestigacaoPassiva, calcMod, calcPercepcaoPassiva, calcSalvaguarda, conjuracoesPorClasse, fmtMod, getDeslocamento, getTamanho, removerMarcadoresDado, toast } from '../utils.js';
import { forcaPrimordialAtiva, getDeslocamentoFinal, getModIniciativa, textoDadosExtrasIniciativa } from './combate.js';
import { char, indiceMagiasCache, especiesCache, passivosTalentosCache } from './estado.js';
import { reservasDeEspacos } from "./reservas-espacos.js";
import { calcularAtaqueItem } from "./ataque-calculo.js";
import { ehArmaDeAtaque, ehEscudoItem } from "../regras-ataque.js";
import { classesDe, reservasDadosVida } from '../regras-multiclasse.js';
import { comQuadrados, deslocamentoComQuadrados } from '../regras-distancia.js';
import { atributoEfetivo } from '../regras-atributos.js';
import { ehProficienteEmSalvaguarda } from '../regras-salvaguardas.js';
import { defesasDeItens, ROTULO_SENTIDO, sentidosDeItens } from '../regras-passivos-itens.js';
import { visaoNoEscuroDaEspecie } from './condicoes.js';
import { gerarHtmlImpressao } from './impressao.js';

/* ===========================================================================
   GERACAO DE PDF (pdf-lib)
   Gera o PDF da ficha desenhando bytes no cliente com pdf-lib, sem depender de
   window.print(), html2canvas ou navigator.share — APIs que o container do app
   instalado (WKWebView iOS em standalone) bloqueia. Funciona igual no navegador
   e no app. Gera a ficha completa: cartao estilizado (1a pagina) + descricoes de
   talentos/caracteristicas/magias fluindo nas paginas seguintes.
   =========================================================================== */

let _pdfLibPromise = null;
function carregarPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (!_pdfLibPromise) {
    _pdfLibPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'js/vendor/pdf-lib.min.js';
      script.onload = () => window.PDFLib ? resolve(window.PDFLib) : reject(new Error('PDFLib nao carregou'));
      script.onerror = () => reject(new Error('Falha ao carregar pdf-lib'));
      document.head.appendChild(script);
    });
  }
  return _pdfLibPromise;
}

// Pontuacao Unicode que a fonte Helvetica (WinAnsi/CP1252) consegue codificar.
// Qualquer outro caractere fora de Latin-1 vira '?' para nao estourar o drawText.
const _PDF_UNICODE_OK = new Set(['–', '—', '‘', '’', '“', '”', '…', '•', '€', '™']);
function _sanitizePdfText(t) {
  if (t == null) return '';
  // O marcador de dado sai ANTES do fallback abaixo: ele e decoracao de
  // tela e a fonte Helvetica nao o codifica -- sem esta linha cada um
  // virava '?' em volta do dado (issue #55).
  let out = '';
  for (const ch of removerMarcadoresDado(String(t))) {
    const cp = ch.codePointAt(0);
    if (cp <= 0xFF || _PDF_UNICODE_OK.has(ch)) out += ch;
    else out += '?';
  }
  return out;
}

/**
 * Monta o subtitulo do cabecalho do cartao do PDF: especie + classes + nivel
 * TOTAL + antecedente + alinhamento. As classes vem de `classesDe(c)`
 * (regras-multiclasse.js), a fonte da verdade -- NAO dos campos ESPELHO
 * `c.classe`/`c.subclasse`, que apontam sempre para a classe INICIAL
 * (ordem 0) e nao mudam quando o personagem multiclassa. Mesmo defeito, e
 * mesma correcao, ja aplicados em ficha.js:270-274 (cabecalho da ficha) e
 * impressao.js:186-206 (impressao).
 *
 * Nivel por classe (`cs.length > 1`) so aparece havendo mais de uma classe --
 * com classe unica o texto sai identico ao formato anterior (que nunca
 * mostrava nivel por classe, so o total). O selo de pre-requisito dispensado
 * (estado.js:seloPrerequisitoDispensado) vira um marcador de texto simples
 * aqui, em vez do badge HTML da tela/impressao: o PDF desenha string plana
 * com pdf-lib, sanitizada para Latin-1 (ver _sanitizePdfText), sem HTML.
 * @param {object} c Personagem.
 * @returns {string} Subtitulo do cartao do PDF.
 */
export function montarSubtituloCartaoPdf(c) {
  const cs = classesDe(c);
  const classes = cs.map((cl) => {
    const subclasse = cl.subclasse ? ` (${cl.subclasse})` : '';
    const nivel = cs.length > 1 ? ` ${cl.nivel}` : '';
    const dispensado = c?.edicoes?.campos?.[`prerequisitoDispensado.${cl.classe}`]
      ? ' (pré-requisito dispensado)' : '';
    return `${cl.classe}${subclasse}${nivel}${dispensado}`;
  }).join(' / ');
  return `${c.especie || ''} ${classes} — Nível ${c.nivel}` +
    `${c.antecedente ? ` | ${c.antecedente}` : ''}${c.alinhamento ? ` | ${c.alinhamento}` : ''}`;
}

/**
 * Sentidos de alcance do personagem como textos do cartão do PDF (ex.:
 * "Visão no Escuro 18 m"), pelas mesmas funções da tela: Visão no Escuro da
 * espécie ou a de item quando a supera (visaoNoEscuroDaEspecie /
 * sentidosDeItens) e os demais sentidos de itens ativos.
 * @param {object} personagem Personagem.
 * @param {object} cacheEspecies Cache de espécies (`{ especies: [...] }`).
 * @returns {string[]} Textos "Sentido N m"; vazio sem nenhum sentido.
 */
export function sentidosDeAlcanceParaPdf(personagem, cacheEspecies) {
  const baseVE = visaoNoEscuroDaEspecie(personagem, cacheEspecies);
  const sentidosItem = sentidosDeItens(personagem, baseVE);
  const veItem = sentidosItem.find(s => s.sentido === 'visao_no_escuro');
  const metrosVE = veItem ? veItem.metros : baseVE;
  const out = [];
  if (metrosVE > 0) out.push(`${ROTULO_SENTIDO.visao_no_escuro} ${metrosVE} m`);
  for (const s of sentidosItem.filter(x => x.sentido !== 'visao_no_escuro')) out.push(`${ROTULO_SENTIDO[s.sentido]} ${s.metros} m`);
  return out;
}

/**
 * Reune os dados da ficha num objeto estruturado para o cartao desenhado do PDF
 * (cabecalho, stats de combate, atributos, salvaguardas, pericias, sentidos,
 * defesas, equipado). Talentos/caracteristicas/magias com descricao vem depois,
 * do HTML de impressao (ver _extrairBlocosDetalhe).
 */
function _montarDadosCartao() {
  // `const info = CLASSES_INFO[char.classe]` saiu daqui: o unico consumidor
  // era o portao "info.conjurador" das caixas de CD/Atq de Magia, que passou
  // a perguntar a conjuracoesPorClasse (abaixo). Sem consumidor, a linha era
  // so uma leitura do espelho da classe INICIAL esperando para ser usada por
  // engano -- e com ela saiu o ultimo uso de CLASSES_INFO neste arquivo.
  const prof = bonusProficiencia(char.nivel);
  const ca = calcCA(char, passivosTalentosCache);
  const ini = getModIniciativa();
  const esp = especiesCache?.especies?.find(e => e.nome === char.especie);
  const desloc = getDeslocamentoFinal(getDeslocamento(esp?.texto_completo || ''));

  const stats = [
    { label: 'CA', value: String(ca) },
    { label: 'PV', value: `${char.pv_atual ?? 0}/${char.pv_max ?? 0}` },
    { label: 'Iniciativa', value: `${fmtMod(ini.valor)}${textoDadosExtrasIniciativa(ini)}` },
    { label: 'Deslocam.', value: deslocamentoComQuadrados(desloc) },
    { label: 'Prof.', value: `+${prof}` },
  ];
  // pv_temporario, nao pv_temp: mesmo campo morto de impressao.js --
  // sem escritor no repositorio, o PV Temporario nunca entrava no PDF.
  if (char.pv_temporario) stats.push({ label: 'PV Temp', value: `+${char.pv_temporario}` });
  // Mesmo portão da ficha e da impressão: um par CD/Atq por CLASSE que
  // conjura (livro:2075). O cartão do PDF tem espaço apertado, então o
  // nome da classe só entra quando há mais de uma conjuradora -- do
  // contrário o rótulo fica idêntico ao de antes.
  {
    const conjuracoes = conjuracoesPorClasse(char);
    const sufixo = conjuracoes.length > 1;
    for (const c of conjuracoes) {
      const rotulo = sufixo ? ` (${c.classe})` : '';
      stats.push({ label: `CD Magia${rotulo}`, value: String(c.cd) });
      stats.push({ label: `Atq Magia${rotulo}`, value: fmtMod(c.ataque) });
    }
  }

  const atributos = ATRIBUTOS_KEYS.map(k => ({
    nome: ATRIBUTOS_NOMES[k],
    mod: fmtMod(calcMod(atributoEfetivo(char, k))),
    val: String(atributoEfetivo(char, k)),
  }));

  const saves = ATRIBUTOS_KEYS.map(k => {
    // Mesma conta da ficha e da impressão (utils.js calcSalvaguarda).
    const p = ehProficienteEmSalvaguarda(char, ATRIBUTOS_NOMES[k]);
    return { nome: ATRIBUTOS_NOMES[k], bonus: fmtMod(calcSalvaguarda(char, k)), prof: p };
  });

  const listaBase = ['Percepção','Intuição','Investigação','Religião','História','Prestidigitação','Furtividade','Persuasão','Atletismo','Medicina','Acrobacia','Enganação','Arcanismo','Sobrevivência','Natureza','Atuação','Intimidação','Lidar com Animais'];
  const pericias = listaBase.map(n => {
    const p = (char.pericias_proficientes || []).includes(n);
    const e = (char.pericias_expertise || []).includes(n);
    const bn = calcBonusPericia(char, n, { emFuria: false, forcaPrimordialAtiva: false });
    return { nome: n, bonus: fmtMod(bn), prof: p, exp: e };
  });

  const sentidos = [
    ['Percepção', calcPercepcaoPassiva(char)],
    ['Intuição', calcIntuicaoPassiva(char)],
    ['Investigação', calcInvestigacaoPassiva(char)],
  ].map(([n, v]) => `${n} ${v}`).concat(sentidosDeAlcanceParaPdf(char, especiesCache).map(comQuadrados));

  // Defesas de itens mágicos ativos (4C): só o tipo, sem repetir os fixos.
  const dItens = defesasDeItens(char);
  const resistPdf = [...(char.resistencias || [])];
  dItens.resistencias.forEach(r => { if (!resistPdf.includes(r.tipo)) resistPdf.push(r.tipo); });
  const imunPdf = [...(char.imunidades || [])];
  dItens.imunidades.forEach(i => { if (!imunPdf.includes(i.tipo)) imunPdf.push(i.tipo); });
  const defesas = [];
  if (resistPdf.length) defesas.push(`Resist.: ${resistPdf.join(', ')}`);
  if ((char.vulnerabilidades || []).length) defesas.push(`Vulner.: ${char.vulnerabilidades.join(', ')}`);
  if (imunPdf.length) defesas.push(`Imun.: ${imunPdf.join(', ')}`);

  const inv = char.inventario || [];
  const equipado = inv.filter(i => i.equipado && (i.quantidade ?? 1) > 0)
    .map(i => `${i.nome}${(i.quantidade ?? 1) > 1 ? ` x${i.quantidade}` : ''}`);

  return {
    nome: char.nome || 'Sem Nome',
    sub: montarSubtituloCartaoPdf(char),
    // Data URL gravado pelo "Trocar foto" da edicao (sempre JPEG, ver
    // processarImagemArquivo em utils.js). Vai embutido no PDF.
    imagem: typeof char.imagem === 'string' && char.imagem.trim() ? char.imagem : '',
    stats, atributos, saves, pericias, sentidos, defesas, equipado,
  };
}

/**
 * Extrai blocos de texto das secoes detalhadas do HTML de impressao (talentos,
 * caracteristicas, tracos, magias com descricao, inventario, detalhes),
 * reaproveitando gerarHtmlImpressao() em vez de reimplementar a logica. Pula as
 * secoes de pagina 1 que ja vao no resumo.
 */
export function extrairBlocosDetalhe(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // 'Equipamento' saiu do conjunto: a secao passou a ter Nome/Efeitos/Detalhes
  // por item (issue #57) e agora flui nas paginas de detalhe como a Mochila.
  // O cartao da pagina 1 continua com o resumo em lista de nomes (_montarDadosCartao).
  const pular = new Set(['Atributos', 'Salvaguardas', 'Pericias', 'Perícias', 'Sentidos Passivos', 'Defesas']);
  const blocos = [];
  const limpar = s => (s || '').replace(/\s+/g, ' ').trim();

  doc.querySelectorAll('.print-section').forEach(sec => {
    const titulo = limpar(sec.querySelector('.print-section-title')?.textContent);
    if (!titulo || pular.has(titulo)) return;
    blocos.push({ t: 'h2', text: titulo });

    const feats = sec.querySelectorAll('.print-feature');
    const spells = sec.querySelectorAll('.print-spell');
    if (feats.length) {
      feats.forEach(f => {
        const nome = limpar(f.querySelector('.print-feature-name')?.textContent);
        if (nome) blocos.push({ t: 'name', text: nome });
        f.querySelectorAll('.print-feature-desc').forEach(d => {
          const tx = limpar(d.textContent);
          if (tx) blocos.push({ t: 'p', text: tx });
        });
      });
    } else if (spells.length) {
      spells.forEach(s => {
        const nome = limpar(s.querySelector('.print-spell-name')?.textContent);
        const meta = limpar(s.querySelector('.print-spell-meta')?.textContent);
        const desc = limpar(s.querySelector('.print-spell-desc')?.textContent);
        if (nome) blocos.push({ t: 'name', text: nome });
        if (meta) blocos.push({ t: 'meta', text: meta });
        if (desc) blocos.push({ t: 'p', text: desc });
      });
    } else if (sec.querySelectorAll('.print-item-magia').length) {
      // Magias de Itens: uma linha compacta por magia ("Magia: item | custo | CD").
      sec.querySelectorAll('.print-item-magia').forEach(it => {
        const nome = limpar(it.querySelector('[class$="-name"]')?.textContent);
        const efeito = limpar(it.querySelector('[class$="-effect"]')?.textContent);
        const linha = [nome, efeito].filter(Boolean).join(': ');
        if (linha) blocos.push({ t: 'p', text: linha });
      });
    } else if (sec.querySelectorAll('.print-inv-item, .print-equip-item').length) {
      // Um bloco por item: nome em negrito, efeito e detalhe em paragrafos
      // proprios. Sem este ramo a secao caia no `else` generico abaixo e a
      // mochila inteira virava UM paragrafo (issue #57). Equipamento usa a
      // mesma estrutura com classes `print-equip-*` -- `[class$="-name"]` e
      // afins casam o sufixo em qualquer prefixo, sem repetir o corpo do
      // ramo para cada uma das duas variantes.
      const moedas = limpar(sec.querySelector('.print-inv-moedas')?.textContent);
      if (moedas && moedas.startsWith('Moedas')) blocos.push({ t: 'meta', text: moedas });
      sec.querySelectorAll('.print-inv-item, .print-equip-item').forEach(it => {
        const nome = limpar(it.querySelector('[class$="-name"]')?.textContent);
        const efeito = limpar(it.querySelector('[class$="-effect"]')?.textContent);
        const detalhe = limpar(it.querySelector('[class$="-detail"]')?.textContent);
        if (nome) blocos.push({ t: 'name', text: nome });
        if (efeito) blocos.push({ t: 'p', text: efeito });
        if (detalhe) blocos.push({ t: 'meta', text: detalhe });
      });
    } else if (sec.querySelectorAll('.print-detail-field').length) {
      // Um bloco por campo, e as quebras de linha do jogador viram
      // paragrafos: `limpar` colapsa \n em espaco, entao Historia e Notas
      // chegavam ao PDF como um paragrafo de dezenas de linhas (issue #57).
      sec.querySelectorAll('.print-detail-field').forEach(campo => {
        const rotulo = limpar(campo.querySelector('.print-detail-label')?.textContent);
        if (rotulo) blocos.push({ t: 'name', text: rotulo });
        const valor = campo.querySelector('.print-detail-value')?.textContent || '';
        valor.split('\n').map(l => limpar(l)).filter(Boolean)
          .forEach(l => blocos.push({ t: 'p', text: l }));
      });
    } else {
      const clone = sec.cloneNode(true);
      clone.querySelector('.print-section-title')?.remove();
      const tx = limpar(clone.textContent);
      if (tx) blocos.push({ t: 'p', text: tx });
    }
  });
  return blocos;
}
// Mede o texto com a mesma fonte e o mesmo algoritmo usados para desenhar os campos.
// Corpos em pontos por grupo do formulário PT-BR. Tabelas usam 8 pt por padrão.
function corpoDoCampo(pagina, id) {
  if (pagina === 1) {
    if ([0, 5, 6, 14, 15, 16, 20, 21, 22, 26].includes(id)) return 12.0;
    if ([1, 7].includes(id)) return 14.0;
    if ([8, 9, 17, 18].includes(id)) return 8.5;
    if ([23, 24, 25, 37, 42, 77, 78, 79, 80, 101, 102, 103, 104].includes(id)) return 10.0;
    if ([27, 29, 35, 43, 49, 51, 53, 67, 81, 83, 85, 87, 89, 91, 93, 95, 97, 99, 105, 107, 111, 113, 115, 118].includes(id)) return 6.0;
    if ([124, 125].includes(id)) return 9.0;
  } else {
    if ([0].includes(id)) return 14.0;
    if ([1, 11, 26].includes(id)) return 12.0;
    if ([12, 67, 113].includes(id)) return 7.5;
    if ([30, 32, 38, 40, 46, 48, 54, 56, 62, 64, 71, 73, 80, 82, 90, 92, 100, 102, 108, 110, 117, 119, 126, 128, 133, 135, 141, 143, 149, 150, 151, 155, 156, 157, 165, 167, 174, 176, 181, 183, 189, 191, 197, 199, 205, 207, 215, 217, 224, 226, 235, 237, 244, 246, 252, 254, 260, 262, 268, 270, 281, 283, 289, 291].includes(id)) return 7.0;
    if ([210].includes(id)) return 8.5;
    if ([294, 295, 296, 297, 298, 299, 300, 301, 302].includes(id)) return 9.0;
  }
  return 8;
}
function ajustarTextoPdf(campo, font, valor, layoutMultilineText, corpo, pedirResumo) {
  const widget = campo.acroField.getWidgets()[0];
  const rect = widget.getRectangle();
  const margem = 1 + (widget.getBorderStyle()?.getWidth() || 0);
  const bounds = { x: 0, y: 0, width: rect.width - 2*margem - .3, height: rect.height - 2*margem - .3 };
  const grande = rect.height > 32 && rect.width > 80;
  if (grande) campo.setAlignment(0);
  let texto = String(valor);
  while (true) {
    texto = _sanitizePdfText(texto).split(/\r?\n/).map(l => l.replace(/\s+/g,' ').trim()).join('\n').trim();
    const max = corpo;
    const min = Math.min(max, grande ? 6.5 : 6);
    for (let passo = 0; passo <= Math.ceil((max-min)*4); passo++) {
      const tamanho = Math.max(min, max - passo/4);
      const umaLinha = !grande && !texto.includes('\n') && font.widthOfTextAtSize(texto, tamanho) <= bounds.width;
      const layout = umaLinha ? null : layoutMultilineText(texto, {alignment:campo.getAlignment(), fontSize:tamanho, font, bounds});
      if (layout && (layout.lines.length * layout.lineHeight > bounds.height ||
          layout.lines.some(l => l.width > bounds.width))) continue;
      if (campo.getMaxLength() && texto.length > campo.getMaxLength()) campo.removeMaxLength();
      if (layout) campo.enableMultiline();
      else campo.disableMultiline();
      campo.setFontSize(tamanho);
      campo.setText(texto);
      return;
    }
    texto = pedirResumo(texto);
    if (texto === null) throw new DOMException('Exportação cancelada', 'AbortError');
  }
}
// Índices dos controles na ordem das anotações do modelo PT-BR de 2024.
// Há campos sobrepostos no modelo. Nas tabelas, usamos o último de cada grupo.
const humano = {
  Eficiente: 'Ao terminar um descanso longo, você ganha Inspiração Heroica.',
  Hábil: 'Você tem proficiência em uma perícia à sua escolha.',
  Versátil: 'Você ganha um talento de origem à sua escolha.'
};
const talentosOrigem = {
  Habilidoso: 'Escolha três proficiências em qualquer combinação de perícias e ferramentas. Pode adquirir este talento mais de uma vez.',
  'Atacante Selvagem': 'Uma vez por turno, ao acertar com uma arma, role os dados de dano da arma duas vezes e escolha qual resultado usar.'
};
function descricaoDoQuadro(bloco, especie, talento, prof, cd) {
  const cab = bloco.querySelector('.print-feature-name');
  if (!cab) return '';
  const nome = cab.firstChild?.textContent.trim();
  const titulo = cab.textContent.trim().replace(/\s+/g,' ').toUpperCase();
  let efeito = Array.from(bloco.children).filter(el => el !== cab)
    .map(el => el.textContent.trim().replace(/\s+/g,' ')).filter(Boolean).join(' ');
  if (talento) efeito = talentosOrigem[nome] || efeito;
  else if (especie === 'Humano') efeito = humano[nome] || efeito;
  else if (especie === 'Aasimar') {
    const aasimar = {
      'Resistência Celestial': 'Resistência a dano necrótico e radiante.',
      'Visão no Escuro': 'Alcance de 18 m.',
      'Mãos Curativas': 'Ação Usar Magia: toque uma criatura para curar ' + prof + 'd4 PV. Uma vez por descanso longo.',
      'Portador da Luz': 'Você conhece o truque Luz e usa Carisma para conjurá-lo.',
      'Revelação Celestial': 'Nível 3: ação bônus, uma vez por descanso longo. Escolha uma forma por até 1 min. Uma vez em cada turno seu, ao causar dano com ataque ou magia, some ' + prof + ' de dano (necrótico no Manto; radiante nas outras formas).',
      'Asas Celestiais': 'Voo igual ao seu deslocamento.',
      'Manto Necrótico': 'Ao transformar-se, não aliados a até 3 m fazem salvaguarda de Carisma CD ' + cd + ' ou ficam amedrontados até o fim do seu próximo turno.',
      'Transfiguração Radiante': 'Luz plena em 3 m e meia-luz por mais 3 m. No fim do seu turno, cada criatura a até 3 m sofre ' + prof + ' de dano radiante.'
    };
    efeito = aasimar[nome] || efeito;
  }
  return [titulo,efeito].filter(Boolean).join('\n');
}

function preencherModelo(doc, font, dados, html, layoutMultilineText) {
  const mapa = new Map(doc.getForm().getFields().map(f => [f.ref.toString(), f]));
  const paginas = doc.getPages().map(p => p.node.Annots().asArray().map(ref => mapa.get(ref.toString())));
  if (paginas[0]?.length !== 128 || paginas[1]?.length !== 303)
    throw new Error('Modelo de ficha incompatível');
  const [frente, verso] = paginas;
  function escrever(campos, id, valor) {
    if (valor == null || valor === '') return;
    const campo = campos[id];
    ajustarTextoPdf(campo, font, valor, layoutMultilineText, corpoDoCampo(campos === frente ? 1 : 2, id), texto => {
      const pagina = campos === frente ? 1 : 2;
      return window.prompt('O texto abaixo é longo para o espaço na página ' + pagina +
        '. Edite a versão que vai para este PDF. A ficha salva no aplicativo mantém o texto original.', texto);
    });
  }
  const f = (id, v) => escrever(frente, id, v);
  const v = (id, valor) => escrever(verso, id, valor);
  const stats = Object.fromEntries(dados.stats.map(s => [s.label, s.value]));
  const classes = classesDe(char);
  const vida = reservasDadosVida(char);
  const itens = (char.inventario || []).filter(i => !i.destruido && (i.quantidade ?? 1) > 0);
  const especie = especiesCache?.especies?.find(e => e.nome === char.especie);
  f(0, dados.nome); f(1, char.nivel); f(8, char.antecedente); f(10, char.xp ?? 0);
  f(9, classes.map(c => classes.length > 1 ? c.classe + ' ' + c.nivel : c.classe).join(' / '));
  f(17, char.especie); f(18, classes.map(c => c.subclasse).filter(Boolean).join(' / '));
  f(5, vida.filter(r => r.total > r.disponiveis).map(r => (r.total - r.disponiveis) + 'd' + r.faces).join('/'));
  f(14, vida.map(r => r.total + 'd' + r.faces).join('/'));
  f(6, char.pv_temporario ?? 0); f(15, char.pv_max); f(16, char.pv_atual);
  f(7, stats.CA); f(20, stats.Iniciativa); f(21, stats['Deslocam.'].split(' (')[0]);
  f(22, calcPercepcaoPassiva(char)); f(23, char.tamanho || (especie && getTamanho(especie.texto_completo || '')));
  f(26, stats['Prof.']);
  if (itens.some(i => i.equipado && ehEscudoItem(i))) frente[19].check();
  if (char.inspiracao_heroica) frente[117].check();
  for (let i = 0; i < 3; i++) {
    if (i < char.morte_sucessos) frente[2+i].check();
    if (i < char.morte_falhas) frente[11+i].check();
  }
  const attrs = { 'Força':[37,42,53], 'Destreza':[79,80,85], 'Constituição':[101,102,105],
    'Inteligência':[24,25,27], 'Sabedoria':[77,78,81], 'Carisma':[103,104,107] };
  for (const a of dados.atributos) { const [mod, valor] = attrs[a.nome]; f(mod,a.mod); f(valor,a.val); }
  for (const s of dados.saves) { const id = attrs[s.nome][2]; f(id,s.bonus); if (s.prof) frente[id+1].check(); }
  const pericias = { 'Arcanismo':29,'História':35,'Investigação':43,'Natureza':49,'Religião':51,
    'Atletismo':67,'Intuição':83,'Lidar com Animais':87,'Medicina':91,'Percepção':95,'Sobrevivência':99,
    'Acrobacia':89,'Furtividade':93,'Prestidigitação':97,'Atuação':111,'Enganação':113,'Intimidação':115,'Persuasão':118 };
  for (const p of dados.pericias) { const id = pericias[p.nome]; f(id,p.bonus); if (p.prof || p.exp) frente[id+1].check(); }
  const impresso = new DOMParser().parseFromString(html, 'text/html');
  const nomes = (el, seletor) => Array.from(el.querySelectorAll(seletor), n => n.textContent.trim().replace(/\*$/, ''));
  const armaduras = nomes(impresso,'.print-prof-armadura');
  ['Leve','Média','Pesada','Escudo'].forEach((a,i) => { if (armaduras.includes(a)) frente[120+i].check(); });
  f(124,nomes(impresso,'.print-prof-arma').join(', '));
  f(125,[...(char.proficiencias_ferramentas || []), ...(char.proficiencias_instrumentos || [])].join(', '));
  const cdDestreza = 'CD ' + (8 + calcMod(atributoEfetivo(char, 'destreza')) + bonusProficiencia(char.nivel));
  // Efeitos do catálogo de equipamento de aventura (Livro do Jogador 2024).
  const equipamentosComDano = new Map([
    ['Óleo', [cdDestreza, '+5 Ígneo', 'DES; dano ígneo em até 1 min']],
    ['Ácido', [cdDestreza, '2d6 Ácido', 'Salvaguarda de Destreza']],
    ['Água Benta', [cdDestreza, '2d8 Radiante', 'Destreza; só ínferos ou mortos-vivos']],
    ['Fogo Alquímico', [cdDestreza, '1d4 Ígneo', 'Destreza; combustão']],
    ['Estrepes', ['CD 15', '1 Perfurante', 'Ao entrar na área; Destreza']],
    ['Armadilha de Caça', ['CD 13', '1d4 Perfurante', 'Ao pisar; Destreza']],
    ['Veneno Básico', ['', '+1d4 Venenoso', 'Arma ou munição revestida']],
  ]);
  const ataques = [];
  const outros = [];
  for (const item of itens) {
    if (ehArmaDeAtaque(item) && item.dados) {
      const a = calcularAtaqueItem(item);
      if (a.danoExibicao && /\d/.test(a.danoExibicao))
        ataques.push({ equipado: !!item.equipado, linha: [item.nome, fmtMod(a.bonusAtq), a.danoExibicao.replace(/,\s*$/, ''), item.dados.propriedades?.replace(/Munição \(Alcance ([\d/]+); ([^)]+)\)/g, '$2 $1 m')] });
    } else if (item.nome === 'Tocha') {
      const a = calcularAtaqueItem({ ...item, tipo: 'arma', dados: { categoria: 'Armas Simples Corpo a Corpo', dano: '1 Ígneo' } });
      outros.push([item.nome, fmtMod(a.bonusAtq), '1 Ígneo', 'Tocha acesa; corpo a corpo']);
    } else if (equipamentosComDano.has(item.nome)) {
      outros.push([item.nome, ...equipamentosComDano.get(item.nome)]);
    } else if (typeof item.dados?.dano === 'string' && /\d/.test(item.dados.dano)) {
      outros.push([item.nome, '', item.dados.dano, '']);
    }
  }
  const todasLinhas = ataques.sort((a,b) => Number(b.equipado) - Number(a.equipado)).map(a => a.linha).concat(outros);
  const linhasArma = [[31,32,33,34],[38,39,40,41],[45,46,47,48],[57,60,63,66],[69,70,71,72],[73,74,75,76]];
  todasLinhas.slice(0, linhasArma.length).forEach((linha,i) => {
    linha.forEach((valor,j) => f(linhasArma[i][j], valor));
  });
  const recursos = [], tracos = [], talentos = [], magias = [];
  for (const sec of impresso.querySelectorAll('.print-section')) {
    const titulo = sec.querySelector('.print-section-title')?.textContent || '';
    const grupo = titulo.startsWith('Traços') ? tracos : titulo === 'Talentos' ? talentos : recursos;
    if (grupo === recursos) grupo.push(...nomes(sec,'.print-feature-name'));
    else {
      const prof = bonusProficiencia(char.nivel);
      const cd = 8 + prof + calcMod(atributoEfetivo(char,'carisma'));
      for (const bloco of sec.querySelectorAll('.print-feature'))
        grupo.push(descricaoDoQuadro(bloco,char.especie,grupo === talentos,prof,cd));
    }
    if (/^Truques$|^\d+º Círculo|^Livro das Sombras - Truques/.test(titulo))
      for (const el of sec.querySelectorAll('.print-spell-name')) {
        const nome = el.firstChild?.textContent.trim();
        if (nome && !magias.some(m => m.nome === nome)) magias.push({nome,circulo:parseInt(titulo) || 0});
      }
  }
  const meio = Math.ceil(recursos.length/2);
  f(109,recursos.slice(0,meio).join('\n')); f(110,recursos.slice(meio).join('\n'));
  f(126,tracos.join('\n\n')); f(127,talentos.join('\n\n'));
  v(12,char.aparencia); v(67,[['História', char.historia_personagem], ['Personalidade', char.personalidade], ['Ideais', char.ideais], ['Laços', char.lacos], ['Defeitos', char.defeitos]].filter(([, texto]) => texto).map(([nome, texto]) => nome + ': ' + texto).join('\n'));
  v(76,char.alinhamento); v(113,(char.idiomas || []).join(', '));
  const continuacao = todasLinhas.slice(linhasArma.length).map(linha => linha.filter(Boolean).join(' | '));
  v(210,[...continuacao,...itens.map(i => i.nome + ((i.quantidade || 1)>1 ? ' ×'+i.quantidade : ''))].join('\n'));
  itens.filter(i => i.sintonizado).slice(0,3).forEach((item,i) => { const id = [220,230,240][i]; v(id,item.nome); verso[id-1].check(); });
  ['pc','pp','pe','po','pl'].forEach((moeda,i) => v(273+i,char.moedas?.[moeda] ?? 0));
  const conj = conjuracoesPorClasse(char);
  const juntar = fn => conj.map(fn).join(' / ');
  v(0,juntar(c => c.atributo)); v(1,juntar(c => fmtMod(calcMod(atributoEfetivo(char, ATRIBUTOS_KEYS.find(k => ATRIBUTOS_NOMES[k] === c.atributo))))));
  v(11,juntar(c => c.cd)); v(26,juntar(c => fmtMod(c.ataque)));
  const gastos = [[2,3,4,5],[13,14,15],[20,21,22],[6,7,8],[16,17,18],[23,24],[9,10],[19],[25]];
  for (const r of reservasDeEspacos().filter(r => r.fonte !== 'pacto')) {
    v(293+r.circulo,r.total);
    gastos[r.circulo-1]?.slice(0,r.total-r.disponiveis).forEach(id => verso[id].check());
  }
  const linhasMagia = [
    [30, 31, 32, 33, 27, 28, 29, 34],
    [38, 39, 40, 41, 35, 36, 37, 42],
    [46, 47, 48, 49, 43, 44, 45, 50],
    [54, 55, 56, 57, 51, 52, 53, 58],
    [62, 63, 64, 65, 59, 60, 61, 66],
    [71, 72, 73, 74, 68, 69, 70, 75],
    [80, 81, 82, 83, 77, 78, 79, 86],
    [90, 91, 92, 93, 87, 88, 89, 96],
    [100, 101, 102, 103, 97, 98, 99, 104],
    [108, 109, 110, 111, 105, 106, 107, 112],
    [117, 118, 119, 120, 114, 115, 116, 121],
    [126, 127, 128, 129, 122, 123, 124, 125],
    [133, 134, 135, 136, 130, 131, 132, 137],
    [141, 142, 143, 144, 138, 139, 140, 145],
    [151, 154, 157, 160, 146, 147, 148, 161],
    [165, 166, 167, 168, 162, 163, 164, 169],
    [174, 175, 176, 177, 170, 171, 172, 173],
    [181, 182, 183, 184, 178, 179, 180, 185],
    [189, 190, 191, 192, 186, 187, 188, 193],
    [197, 198, 199, 200, 194, 195, 196, 201],
    [205, 206, 207, 208, 202, 203, 204, 209],
    [215, 216, 217, 218, 211, 212, 213, 214],
    [224, 225, 226, 227, 221, 222, 223, 228],
    [235, 236, 237, 238, 231, 232, 233, 234],
    [244, 245, 246, 247, 241, 242, 243, 248],
    [252, 253, 254, 255, 249, 250, 251, 256],
    [260, 261, 262, 263, 257, 258, 259, 264],
    [268, 269, 270, 271, 265, 266, 267, 272],
    [281, 282, 283, 284, 278, 279, 280, 285],
    [289, 290, 291, 292, 286, 287, 288, 293]
  ];
  magias.slice(0,linhasMagia.length).forEach((m,i) => {
    const [circ,nome,tempo,alcance,c,r,mat,notas] = linhasMagia[i];
    const info = (char.magias_customizadas || []).find(s => s.nome === m.nome) || indiceMagiasCache?.find(s => s.nome === m.nome) || {};
    v(circ,m.circulo); v(nome,m.nome); const tempoCompleto = String(info.tempo_conjuracao || '').trim();
    const partes = tempoCompleto.split(/,\s*/, 1);
    const tipo = partes[0].replace(/ ou Ritual$/i, '').replace(/^(\d+) minutos?$/i, '$1 min');
    const bonus = /^ação b[oô]nus$/i.test(tipo);
    v(tempo, bonus ? 'Bônus' : tipo);
    if (tempoCompleto.includes(',')) {
      const condicao = tempoCompleto.slice(tempoCompleto.indexOf(',') + 1).trim();
      const nota = condicao.replace(/^que você realiza imediatamente após atingir uma criatura com um ataque com arma à distância$/i, 'Acerto com arma à distância');
      v(notas, nota);
    } else if (bonus) {
      v(notas, 'Ação bônus');
    }
     v(alcance,info.alcance);
    if (/concentra/i.test(info.duracao)) verso[c].check();
    if (/ritual/i.test(info.tempo_conjuracao)) verso[r].check();
    if (/\bM\b/i.test(info.componentes)) verso[mat].check();
  });
  doc.getForm().updateFieldAppearances(font);
}

/** Dados do cartão do PDF da ficha atual (exposto para teste; o PDF usa os mesmos dados). */
export function montarDadosCartaoPdf() {
  return _montarDadosCartao();
}

async function gerarPdfFicha() {
  const PDFLib = await carregarPdfLib();
  const dados = _montarDadosCartao();
  const html = await gerarHtmlImpressao();
  const url = new URL('../../assets/pdf/Ficha-DD-2024-em-PT-BR-Editavel.pdf', import.meta.url);
  const resposta = await fetch(url);
  if (!resposta.ok) throw new Error('Falha ao carregar o modelo da ficha');
  const doc = await PDFLib.PDFDocument.load(await resposta.arrayBuffer());
  const fonte = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  preencherModelo(doc, fonte, dados, html, PDFLib.layoutMultilineText);
  return doc.save();
}

/**
 * Gera o PDF completo da ficha e entrega via Blob + link de download. No iOS
 * standalone o link abre o PDF no visor nativo (com botao de compartilhar), sem
 * os bloqueios de print/share do container.
 */
export async function baixarPdfFicha() {
  toast('Gerando PDF...', 'info');
  try {
    const bytes = await gerarPdfFicha();
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const nome = `Ficha ${char.nome || 'personagem'}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
    baixarArquivo(blob, nome);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    console.error('Erro ao gerar PDF:', err);
    toast('Erro ao gerar PDF', 'danger');
  }
}

