import type { Person } from '../types/types';

export const FALLBACK_SILHOUETTE =
  'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 24 24" fill="%23c0b0a0"><path d="M12 2a5 5 0 1 0 5 5 5 5 0 0 0-5-5zm0 14c-5.33 0-8 2.67-8 4v2h16v-2c0-1.33-2.67-4-8-4z"/></svg>';

export function parseCSV(csvText: string): Person[] {
  if (!csvText) return [];

  // Normalise les sauts de ligne (\r\n ou \r -> \n) pour éviter les retours chariots parasites
  const cleanText = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const lines = cleanText.split('\n');
  if (lines.length <= 1) return [];

  // Excel en français exporte souvent avec des points-virgules
  const separator = lines[0].includes(';') ? ';' : ',';
  const headers = lines[0].split(separator).map((h) => h.trim());
  const isTrue = (v?: string) => ['TRUE', 'VRAI', 'OUI'].includes((v || '').toUpperCase());

  return lines
    .slice(1)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const values = line.split(separator).map((v) => v.trim());
      const row: Record<string, string> = {};

      headers.forEach((header, index) => {
        row[header] = values[index] || '';
      });

      return {
        id: row['ID'] || '',
        nom: row['Nom'] || '',
        nomNaissance: row['Nom naissance'] || '',
        prenom: row['Prénom'] || '',
        autresPrenoms: row['Autres prénoms'] || '',
        dateNaissance: row['Date naissance'] || '',
        jourMoisNaissance: row['Jour/mois naissance'] || '',
        dateDeces: row['Date décès'] || '',
        jourMoisDeces: row['Jour/mois décès'] || '',
        mere: row['Mère'] || '',
        pere: row['Père'] || '',
        enfants: row['Enfants'] || '',
        conjoint: row['Conjoint'] || '',
        sexe: row['Sexe'] || '',
        maison: row['Maison'] || '',
        divorced: isTrue(row['Divorcé']),
        quizz: isTrue(row['Quizz']),
      };
    });
}

export function getFormattedName(p: Person): string {
  return `${p.prenom} ${p.nomNaissance}`.trim();
}

export function getFormattedDateAndAge(p: Person): { displayDate: string; ageText: string } {
  const birthYear = parseInt(p.dateNaissance, 10);
  const deathYear = parseInt(p.dateDeces, 10);
  
  // 1. Construction de la date d'affichage (Ex: "15/04/1990 - 20/11/2020")
  let displayDate = p.dateNaissance || '';
  if (p.jourMoisNaissance && p.dateNaissance) {
    displayDate = `${p.jourMoisNaissance}/${p.dateNaissance}`;
  }
  
  if (p.dateDeces) {
    let decesStr = p.dateDeces;
    if (p.jourMoisDeces) {
      decesStr = `${p.jourMoisDeces}/${p.dateDeces}`;
    }
    displayDate += displayDate ? ` - ${decesStr}` : decesStr;
  }

  // 2. Calcul précis de l'âge
  let ageText = '';
  
  if (!isNaN(birthYear)) {
    // Fonction utilitaire pour extraire le jour et le mois depuis "JJ/MM"
    const parseDM = (dm: string | undefined) => {
      if (!dm) return null;
      const parts = dm.split('/');
      if (parts.length >= 2) {
        return { day: parseInt(parts[0], 10), month: parseInt(parts[1], 10) };
      }
      return null;
    };

    const bDM = parseDM(p.jourMoisNaissance);
    const isFemale = p.sexe?.toUpperCase() === 'F';
    const decedeText = isFemale ? 'décédée' : 'décédé';

    if (!isNaN(deathYear)) {
      // --- PERSONNE DÉCÉDÉE ---
      let age = deathYear - birthYear;
      const dDM = parseDM(p.jourMoisDeces);
      
      // Ajustement : si le mois/jour de décès est AVANT le mois/jour de naissance, on enlève 1 an
      if (bDM && dDM) {
        if (dDM.month < bDM.month || (dDM.month === bDM.month && dDM.day < bDM.day)) {
          age--;
        }
      }
      
      if (age < 1) {
        ageText = `${decedeText} à moins d'un an`;
      } else {
        ageText = `${decedeText} à ${age} ans`;
      }

    } else {
      // --- PERSONNE VIVANTE ---
      const today = new Date();
      let age = today.getFullYear() - birthYear;
      
      // Ajustement : si l'anniversaire n'est pas encore passé cette année, on enlève 1 an
      if (bDM) {
        const currentMonth = today.getMonth() + 1; // getMonth() commence à 0
        const currentDay = today.getDate();
        if (currentMonth < bDM.month || (currentMonth === bDM.month && currentDay < bDM.day)) {
          age--;
        }
      }
      
      if (age >= 0) {
        ageText = `${age} ans`;
      }
    }
  }

  return { displayDate, ageText };
}

// Les photos sont chargées depuis le dossier Drive privé après authentification.
let familyPhotos: Record<string, string> = {};

export function setFamilyPhotos(photos: Record<string, string>): void {
  familyPhotos = { ...familyPhotos, ...photos };
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('family-photos-updated'));
}

export function clearFamilyPhotos(): void {
  familyPhotos = {};
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('family-photos-updated'));
}

export function getPhotoUrl(id: string): string {
  return familyPhotos[id] || FALLBACK_SILHOUETTE;
}

export function hasPhoto(id: string): boolean {
  return Boolean(familyPhotos[id]);
}

export function getCloseFamilyIds(target: Person, persons: Person[]): Set<string> {
  const family = new Set<string>();
  family.add(target.id);

  if (target.conjoint) family.add(target.conjoint);
  if (target.mere) family.add(target.mere);
  if (target.pere) family.add(target.pere);

  // Enfants directs
  persons.forEach((p) => {
    if (p.mere === target.id || p.pere === target.id) {
      family.add(p.id);
    }
  });

  // Frères et sœurs directs
  if (target.mere || target.pere) {
    persons.forEach((p) => {
      if (
        (target.mere && p.mere === target.mere) ||
        (target.pere && p.pere === target.pere)
      ) {
        family.add(p.id);
      }
    });
  }

  return family;
}