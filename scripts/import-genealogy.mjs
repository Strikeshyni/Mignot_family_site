import fs from "node:fs";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";

const input = process.argv[2] ?? "Genealogie_Mignot_Montgolfier.csv";
const databaseURL = process.env.FIREBASE_DATABASE_URL;
if (!databaseURL) throw new Error("Définir FIREBASE_DATABASE_URL.");
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  throw new Error("Définir GOOGLE_APPLICATION_CREDENTIALS vers un fichier de compte de service conservé hors du dépôt.");
}

// Petit parseur CSV respectant les champs entre guillemets.
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (c === '"' && quoted && next === '"') { cell += '"'; i++; }
    else if (c === '"') quoted = !quoted;
    else if (c === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && next === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(v => v.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  const [headers, ...data] = rows;
  return data.map(values => Object.fromEntries(headers.map((h, i) => [h.trim(), (values[i] ?? "").trim()])));
}
const truthy = value => ["TRUE", "VRAI", "OUI"].includes(String(value).toUpperCase());
const records = parseCsv(fs.readFileSync(input, "utf8"));
const privateTree = {};
const publicTree = {};
for (const r of records) {
  const id = r.ID;
  if (!id) continue;
  const person = {
    id, nomNaissance: r["Nom naissance"] ?? "", prenom: r["Prénom"] ?? "",
    autresPrenoms: r["Autres prénoms"] ?? "", dateNaissance: r["Date naissance"] ?? "",
    jourMoisNaissance: r["Jour/mois naissance"] ?? "", dateDeces: r["Date décès"] ?? "",
    jourMoisDeces: r["Jour/mois décès"] ?? "", mere: r.Mère ?? "", pere: r.Père ?? "",
    conjoint: r.Conjoint ?? "", sexe: r.Sexe ?? "", maison: r.Maison ?? "",
    divorced: truthy(r.Divorcé), quizz: truthy(r.Quizz)
  };
  privateTree[id] = person;
  // Données minimales pour dessiner l'arbre public : aucun nom de famille, date, maison ou détail.
  publicTree[id] = {
    id, prenom: person.prenom, mere: person.mere, pere: person.pere,
    conjoint: person.conjoint, photoId: id
  };
}
initializeApp({ credential: applicationDefault(), databaseURL });
await getDatabase().ref().update({ publicTree, privateTree });
console.log(`Import terminé : ${Object.keys(privateTree).length} fiches. Le nœud rooms a été conservé.`);
