// Texte tapé par l'utilisateur
let input = "";

const STORAGE_KEY = "digitalNotebookContent";

// Géométrie du carnet (doit rester cohérente avec les variables CSS)
const PAGE_W = 380;
const PAGE_H = 540;
const BINDING_W = 20;
const CANVAS_W = PAGE_W * 2 + BINDING_W;
const CANVAS_H = PAGE_H;

// Typographie et mise en page
const BASE_FONT_SIZE = 15;
const LINE_SPACING = 30;
const MARGIN_TOP = 40;
const MARGIN_BOTTOM = 40;
const MARGIN_SIDE = 40;

function setup() {
  const canvas = createCanvas(CANVAS_W, CANVAS_H);
  canvas.parent("page-canvas-wrapper");

  textFont("Georgia");
  textAlign(LEFT, BASELINE);

  loadFromStorage();
}

function draw() {
  clear();
  drawLines();
  drawText();
}

function drawLines() {
  const textAreaHeight = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM;
  const maxLinesPerPage = floor(textAreaHeight / LINE_SPACING);

  stroke(200, 190, 175);
  strokeWeight(0.5);

  for (let i = 0; i < maxLinesPerPage; i++) {
    const y = MARGIN_TOP + i * LINE_SPACING;

    // Page gauche
    const leftStartX = MARGIN_SIDE;
    const leftEndX = PAGE_W - MARGIN_SIDE;
    line(leftStartX, y, leftEndX, y);

    // Page droite
    const rightOffsetX = PAGE_W + BINDING_W;
    const rightStartX = rightOffsetX + MARGIN_SIDE;
    const rightEndX = rightOffsetX + PAGE_W - MARGIN_SIDE;
    line(rightStartX, y, rightEndX, y);
  }

  noStroke();
}

function normalizeWord(raw) {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // retire les accents
    .replace(/[^a-z]/g, ""); // garde uniquement les lettres
}

function computeFrequencies(words) {
  const freq = {};
  for (let i = 0; i < words.length; i++) {
    const n = normalizeWord(words[i]);
    if (!n) continue;
    freq[n] = (freq[n] || 0) + 1;
  }
  return freq;
}

function getColorForCount(count) {
  if (count <= 1) {
    // couleur normale #282320
    return color(40, 35, 32);
  }
  if (count === 2) {
    return color(190, 70, 50);
  }
  if (count === 3) {
    return color(160, 20, 10);
  }
  return color(110, 0, 0);
}

function getFontSizeForCount(count) {
  if (count <= 1) return BASE_FONT_SIZE;
  return BASE_FONT_SIZE + (count - 1) * 3;
}

function drawText() {
  const rawWords = input.split(/\s+/).filter((w) => w.length > 0);
  if (rawWords.length === 0) return;

  const textAreaWidth = PAGE_W - MARGIN_SIDE * 2;
  const textAreaHeight = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM;
  const maxLinesPerPage = floor(textAreaHeight / LINE_SPACING);

  textSize(BASE_FONT_SIZE);

  // Construire les lignes en utilisant uniquement la taille de base
  const lines = [];
  let currentLine = [];
  let currentWidth = 0;

  for (let i = 0; i < rawWords.length; i++) {
    const word = rawWords[i];
    const advance = textWidth(word + " ");

    if (currentLine.length > 0 && currentWidth + advance > textAreaWidth) {
      lines.push(currentLine);
      currentLine = [{ word, advance }];
      currentWidth = advance;
    } else {
      currentLine.push({ word, advance });
      currentWidth += advance;
    }
  }
  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  const freqMap = computeFrequencies(rawWords);

  // Afficher les lignes sur les deux pages
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const pageIndex = floor(lineIndex / maxLinesPerPage); // 0 = gauche, 1 = droite
    if (pageIndex > 1) break; // on ne dessine que deux pages

    const lineInPage = lineIndex % maxLinesPerPage;
    const y = MARGIN_TOP + lineInPage * LINE_SPACING;

    const pageOffsetX = pageIndex === 0 ? 0 : PAGE_W + BINDING_W;
    let x = pageOffsetX + MARGIN_SIDE;

    const wordsInLine = lines[lineIndex];
    for (let j = 0; j < wordsInLine.length; j++) {
      const { word, advance } = wordsInLine[j];
      const norm = normalizeWord(word);
      const count = norm && freqMap[norm] ? freqMap[norm] : 1;

      const c = getColorForCount(count);
      fill(c);

      const size = getFontSizeForCount(count);
      textSize(size);
      text(word, x, y);

      // L'avancement horizontal reste basé sur la taille de base
      x += advance;
    }
  }
}

function loadFromStorage() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (typeof saved === "string") {
      input = saved;
    }
  } catch (e) {
    // localStorage peut être désactivé
    console.warn("Impossible de charger depuis localStorage", e);
  }
}

function saveToStorage() {
  try {
    window.localStorage.setItem(STORAGE_KEY, input);
  } catch (e) {
    console.warn("Impossible d'enregistrer dans localStorage", e);
  }
}

function keyPressed() {
  if (keyCode === BACKSPACE) {
    if (input.length > 0) {
      input = input.slice(0, -1);
      saveToStorage();
    }
    // Empêche le backspace de naviguer en arrière dans le navigateur
    return false;
  }
}

function keyTyped() {
  // p5.js déclenche keyTyped uniquement pour les caractères imprimables
  if (key && key.length === 1) {
    input += key;
    saveToStorage();
  }
  // Empêche les comportements par défaut
  return false;
}
