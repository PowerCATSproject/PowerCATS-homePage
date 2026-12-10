// Dashboard PowerCATS — lê os sensores pelo broker MQTT público da HiveMQ.
//
// Caminho dos dados:
//   sensores -> gateways (LG01 / UG65) -> Mosquitto do servidor PowerCATS
//   -> ponte (só saída) -> broker.hivemq.com -> esta página (WebSocket seguro).
//
// Sem credenciais: o broker público aceita conexão anônima.
// Tudo o que chega é tratado como texto (textContent), nunca como HTML,
// porque qualquer pessoa pode publicar no broker público.

const BROKER_URL = 'wss://broker.hivemq.com:8884/mqtt';
const PREFIXO = 'powercats-ifsc-x7k2/';
const TOPICO = PREFIXO + 'sensor/#';

const NOMES_GATEWAY = {
  lg01: 'Dragino LG01',
  ug65: 'Milesight UG65',
};

const MAX_LOG = 60;            // linhas na tabela de mensagens
const MAX_PONTOS = 30;         // pontos em cada mini gráfico
const MAX_GATEWAYS = 8;        // limite de cartões (evita lixo de terceiros)
const MAX_BYTES = 2048;        // mensagens maiores são ignoradas

// ---------- Estado ----------
const gateways = new Map();    // chave do tópico -> { el, historico, ultimoContador, ultimaHora }
let totalOk = 0;
let totalIgnoradas = 0;
let ultimaHora = null;

// ---------- Elementos ----------
const $ = (id) => document.getElementById(id);
const elStatus = $('status');
const elStatusTexto = $('status-texto');
const elCartoes = $('cartoes');
const elVazio = $('vazio');
const elLog = $('log');
const modeloCartao = $('modelo-cartao');

// ---------- Conexão ----------
const client = mqtt.connect(BROKER_URL, {
  clientId: 'powercats-dash-' + Math.random().toString(16).slice(2, 10),
  clean: true,
  reconnectPeriod: 3000,
  connectTimeout: 10000,
});

client.on('connect', () => {
  definirStatus('conectado', 'Conectado');
  client.subscribe(TOPICO, { qos: 0 });
});
client.on('reconnect', () => definirStatus('conectando', 'Reconectando…'));
client.on('offline', () => definirStatus('desconectado', 'Sem conexão'));
client.on('error', () => definirStatus('desconectado', 'Erro de conexão'));
client.on('message', aoReceber);

function definirStatus(estado, texto) {
  elStatus.dataset.estado = estado;
  elStatusTexto.textContent = texto;
}

// ---------- Recebimento ----------
function aoReceber(topico, mensagem) {
  const agora = new Date();
  const texto = new TextDecoder().decode(mensagem);

  if (mensagem.length > MAX_BYTES) {
    return ignorar(agora, topico, '(mensagem muito grande)');
  }

  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    return ignorar(agora, topico, texto);
  }

  const leitura = normalizar(dados);
  if (!leitura) return ignorar(agora, topico, texto);

  const chave = topico.slice(PREFIXO.length);           // ex.: sensor/lora/lg01
  let gw = gateways.get(chave);
  if (!gw) {
    if (gateways.size >= MAX_GATEWAYS) return ignorar(agora, topico, texto);
    gw = criarCartao(chave);
    gateways.set(chave, gw);
  }

  totalOk++;
  ultimaHora = agora;
  registrarLog(agora, topico, texto, false);
  atualizarCartao(gw, leitura, agora);
  atualizarResumo();
}

function ignorar(agora, topico, texto) {
  totalIgnoradas++;
  registrarLog(agora, topico, texto, true);
  atualizarResumo();
}

// Aceita os dois formatos que chegam hoje:
//   LG01: {"luz","alerta","vib_cnt","corr","pot","cnt"}
//   UG65: {"luminosidade","alerta_vibracao","contagem_vibracao","corrente_a","potencia_w","contador","devEUI",...}
// e também o formato antigo do UG65, com "data" em Base64 (9 bytes, ou 17 com o id do dispositivo).
function normalizar(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;

  if (typeof d.data === 'string' && d.luminosidade === undefined) {
    const bytes = base64ParaBytes(d.data);
    if (!bytes || bytes.length < 9) return null;
    d = {
      ...d,
      luminosidade: (bytes[0] << 8) | bytes[1],
      alerta_vibracao: bytes[2],
      contagem_vibracao: bytes[3],
      corrente_a: ((bytes[4] << 8) | bytes[5]) / 1000,
      potencia_w: ((bytes[6] << 8) | bytes[7]) / 10,
      contador: bytes[8],
      id: bytes.length >= 17 ? paraHex(bytes.slice(9, 17)) : undefined,
    };
  }

  const l = {
    luz: numero(d.luz ?? d.luminosidade),
    alerta: numero(d.alerta ?? d.alerta_vibracao),
    vibCnt: numero(d.vib_cnt ?? d.contagem_vibracao),
    corrente: numero(d.corr ?? d.corrente_a),
    potencia: numero(d.pot ?? d.potencia_w),
    contador: numero(d.cnt ?? d.contador),
    id: textoCurto(d.id ?? d.devEUI),
    nome: textoCurto(d.deviceName),
  };

  // Precisa ter ao menos as três medidas e o contador.
  if ([l.luz, l.corrente, l.potencia, l.contador].some((v) => v === null)) return null;
  return l;
}

function numero(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) ? n : null;
}

function textoCurto(v) {
  return typeof v === 'string' && v.length <= 40 ? v : null;
}

function base64ParaBytes(b64) {
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function paraHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

// ---------- Cartões ----------
function criarCartao(chave) {
  const el = modeloCartao.content.firstElementChild.cloneNode(true);
  const ultimoNivel = chave.split('/').pop();
  el.querySelector('.cartao-nome').textContent = NOMES_GATEWAY[ultimoNivel] || ultimoNivel;
  el.querySelector('.cartao-sub').textContent = chave;
  elVazio.hidden = true;
  elCartoes.appendChild(el);
  return { el, historico: { luz: [], corrente: [], potencia: [] }, ultimoContador: null, ultimaHora: null };
}

function atualizarCartao(gw, l, agora) {
  const el = gw.el;

  if (l.id || l.nome) {
    const partes = [gw.el.querySelector('.cartao-sub').textContent.split(' · ')[0]];
    if (l.nome) partes.push(l.nome);
    if (l.id) partes.push('id ' + l.id);
    el.querySelector('.cartao-sub').textContent = partes.join(' · ');
  }

  definirMetrica(el, 'luz', formatar(l.luz, 0));
  definirMetrica(el, 'corrente', formatar(l.corrente, 3) + ' A');
  definirMetrica(el, 'potencia', formatar(l.potencia, 1) + ' W');

  const emAlerta = l.alerta === 1 || (l.vibCnt !== null && l.vibCnt > 0);
  const vib = el.querySelector('[data-campo="vibracao"]');
  vib.dataset.estado = emAlerta ? 'alerta' : 'ok';
  vib.querySelector('.metrica-valor').textContent = emAlerta ? 'Alerta' : 'OK';
  vib.querySelector('.metrica-extra').textContent =
    l.vibCnt === null ? '' : `${l.vibCnt} evento${l.vibCnt === 1 ? '' : 's'} no último envio`;

  for (const campo of ['luz', 'corrente', 'potencia']) {
    const h = gw.historico[campo];
    h.push(l[campo]);
    if (h.length > MAX_PONTOS) h.shift();
    desenharGrafico(el.querySelector(`[data-campo="${campo}"] polyline`), h);
  }

  // Contador: avisa se pulou ou repetiu (o do UG65 vai de 0 a 255 e recomeça).
  let nota = '';
  if (gw.ultimoContador !== null) {
    const esperado = gw.ultimoContador + 1;
    const voltaDoByte = gw.ultimoContador === 255 && l.contador === 0;
    if (l.contador === gw.ultimoContador) nota = 'contador repetido';
    else if (l.contador !== esperado && !voltaDoByte) nota = `salto no contador (${gw.ultimoContador} → ${l.contador})`;
  }
  gw.ultimoContador = l.contador;
  gw.ultimaHora = agora;

  el.querySelector('.cartao-contador').textContent = `Contador de transmissões da placa: ${l.contador}`;
  el.querySelector('.cartao-alerta').textContent = nota;
  atualizarTempos();
}

function definirMetrica(el, campo, valor) {
  el.querySelector(`[data-campo="${campo}"] .metrica-valor`).textContent = valor;
}

function formatar(n, casas) {
  return n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
}

function desenharGrafico(polyline, valores) {
  if (valores.length < 2) {
    polyline.setAttribute('points', '');
    return;
  }
  const min = Math.min(...valores);
  const max = Math.max(...valores);
  const faixa = max - min || 1;
  const passo = 100 / (MAX_PONTOS - 1);
  const inicio = 100 - passo * (valores.length - 1);
  const pontos = valores.map((v, i) => {
    const x = inicio + passo * i;
    const y = 22 - ((v - min) / faixa) * 20;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  polyline.setAttribute('points', pontos.join(' '));
}

// ---------- Log e resumo ----------
function registrarLog(agora, topico, texto, ignorada) {
  const tr = document.createElement('tr');
  if (ignorada) tr.className = 'ignorada';
  for (const valor of [hora(agora), topico.slice(0, 120), texto.slice(0, 500)]) {
    const td = document.createElement('td');
    td.textContent = valor;
    tr.appendChild(td);
  }
  elLog.prepend(tr);
  while (elLog.children.length > MAX_LOG) elLog.lastElementChild.remove();
}

function atualizarResumo() {
  $('total-ok').textContent = totalOk;
  $('total-ignoradas').textContent = totalIgnoradas;
  $('ultima').textContent = ultimaHora ? hora(ultimaHora) : '—';
}

function hora(d) {
  return d.toLocaleTimeString('pt-BR', { hour12: false });
}

function atualizarTempos() {
  const agora = Date.now();
  for (const gw of gateways.values()) {
    if (!gw.ultimaHora) continue;
    const s = Math.round((agora - gw.ultimaHora.getTime()) / 1000);
    gw.el.querySelector('.cartao-tempo').textContent =
      s < 5 ? 'agora' : s < 60 ? `há ${s} s` : `há ${Math.floor(s / 60)} min`;
  }
}

setInterval(atualizarTempos, 1000);
