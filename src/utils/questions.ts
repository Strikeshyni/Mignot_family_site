import type { Person } from '../types/types';
import { getFormattedName, getPhotoUrl, hasPhoto } from './helper';

export type QuestionType =
  | 'MATCH_PHOTO'
  | 'MATCH_NAME'
  | 'FIND_PARENT'
  | 'COUNT_CHILDREN'
  | 'ORDER_BY_AGE'
  | 'FIND_HOUSE';

export interface Option {
  label: string;
  photoUrl?: string;
  isCorrect: boolean;
  explanation: string;
}

export interface Question {
  type: QuestionType;
  prompt: string;
  photoUrl?: string;
  couplePhotos?: [string, string];
  options?: Option[];
  correctAnswerLabel: string;
  itemsToOrder?: Person[];
  correctOrderIds?: string[];
  childrenList?: Person[];
  correctCount?: number;
}

const QUESTION_COUNT = 10;

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function birthTime(p: Person): number {
  const [day, month] = (p.jourMoisNaissance || '').split(/[-/]/).map((v) => parseInt(v, 10));
  return new Date(parseInt(p.dateNaissance, 10) || 0, (month || 1) - 1, day || 1).getTime();
}

/** Tire des mauvaises réponses : même sexe si possible, noms tous différents. */
function pickDistractors(answer: Person, pool: Person[], exclude: string[] = []): Person[] {
  const names = new Set([getFormattedName(answer)]);
  const picked: Person[] = [];
  const candidates = shuffle(pool.filter((p) => p.id !== answer.id && !exclude.includes(p.id)));
  const sameSex = candidates.filter((p) => p.sexe === answer.sexe);
  for (const p of [...sameSex, ...candidates]) {
    if (picked.length === 2) break;
    const name = getFormattedName(p);
    if (!names.has(name)) {
      names.add(name);
      picked.push(p);
    }
  }
  return picked;
}

/**
 * @param everyone toute la famille (sert à calculer les liens)
 * Les personnes interrogées sont celles marquées "Quizz" dans le CSV, ou tout le monde sinon.
 */
export function generateQuestions(everyone: Person[]): Question[] {
  const flagged = everyone.filter((p) => p.quizz);
  const targets = flagged.length >= 5 ? flagged : everyone;
  const byId = new Map(everyone.map((p) => [p.id, p]));
  const used = new Set<string>();

  /** Choisit une personne pas encore utilisée pour ce type de question. */
  const take = (prefix: string, candidates: Person[]): Person | undefined => {
    const target = shuffle(candidates.filter((p) => !used.has(`${prefix}_${p.id}`)))[0];
    if (target) used.add(`${prefix}_${target.id}`);
    return target;
  };

  const generation = (p: Person, seen = new Set<string>()): number => {
    if (seen.has(p.id)) return 0;
    seen.add(p.id);
    const parent = byId.get(p.mere) || byId.get(p.pere);
    if (parent) return generation(parent, seen) + 1;
    const spouse = byId.get(p.conjoint);
    return spouse && (spouse.mere || spouse.pere) ? generation(spouse, seen) : 0;
  };

  const builders: Record<QuestionType, () => Question | null> = {
    FIND_HOUSE: () => {
      const target = take('house', targets.filter((p) => p.maison));
      if (!target) return null;
      const houses = Array.from(new Set(everyone.map((p) => p.maison).filter(Boolean)));
      const wrong = shuffle(houses.filter((h) => h !== target.maison)).slice(0, 2);
      if (wrong.length < 2) return null;
      const name = getFormattedName(target);
      return {
        type: 'FIND_HOUSE',
        prompt: `À quelle maison (ou famille) appartient ${name} ?`,
        ...(hasPhoto(target.id) && { photoUrl: getPhotoUrl(target.id) }),
        options: shuffle([
          { label: target.maison, isCorrect: true, explanation: `${name} appartient bien à la maison ${target.maison}.` },
          ...wrong.map((h) => ({ label: h, isCorrect: false, explanation: `Non, ${name} n'appartient pas à la maison ${h}.` })),
        ]),
        correctAnswerLabel: target.maison,
      };
    },

    ORDER_BY_AGE: () => {
      // Des dates toutes différentes : avec des jumeaux, deux ordres seraient justes
      const seen = new Set<number>();
      const items: Person[] = [];
      for (const p of shuffle(targets.filter((p) => p.dateNaissance && p.jourMoisNaissance && !p.dateDeces))) {
        if (items.length === 5) break;
        if (!seen.has(birthTime(p))) {
          seen.add(birthTime(p));
          items.push(p);
        }
      }
      if (items.length < 5) return null;
      const sorted = [...items].sort((a, b) => birthTime(a) - birthTime(b));
      // La liste de départ ne doit pas être déjà dans le bon ordre
      if (items.every((p, i) => p.id === sorted[i].id)) items.reverse();
      return {
        type: 'ORDER_BY_AGE',
        prompt: 'Rangez ces personnes de la plus ÂGÉE à la plus JEUNE (haut = plus âgé)',
        correctAnswerLabel: sorted.map((p) => p.prenom || getFormattedName(p)).join(' ➔ '),
        itemsToOrder: items,
        correctOrderIds: sorted.map((p) => p.id),
      };
    },

    MATCH_PHOTO: () => {
      const withPhoto = targets.filter((p) => hasPhoto(p.id));
      const target = take('mp', withPhoto);
      if (!target) return null;
      const wrong = pickDistractors(target, withPhoto);
      if (wrong.length < 2) return null;
      const name = getFormattedName(target);
      return {
        type: 'MATCH_PHOTO',
        prompt: `Retrouvez la photo de : ${name}`,
        options: shuffle([
          { label: name, photoUrl: getPhotoUrl(target.id), isCorrect: true, explanation: `C'est bien ${name}.` },
          ...wrong.map((d) => ({ label: getFormattedName(d), photoUrl: getPhotoUrl(d.id), isCorrect: false, explanation: `Vous avez choisi ${getFormattedName(d)}.` })),
        ]),
        correctAnswerLabel: name,
      };
    },

    MATCH_NAME: () => {
      const target = take('mn', targets.filter((p) => hasPhoto(p.id)));
      if (!target) return null;
      const wrong = pickDistractors(target, targets);
      if (wrong.length < 2) return null;
      const name = getFormattedName(target);
      return {
        type: 'MATCH_NAME',
        prompt: 'Qui est représenté sur cette photo ?',
        photoUrl: getPhotoUrl(target.id),
        options: shuffle([
          { label: name, isCorrect: true, explanation: `Exact ! C'est ${name}.` },
          ...wrong.map((d) => ({ label: getFormattedName(d), isCorrect: false, explanation: `Ce n'est pas ${getFormattedName(d)}.` })),
        ]),
        correctAnswerLabel: name,
      };
    },

    FIND_PARENT: () => {
      const target = take('fp', targets.filter((p) => byId.has(p.mere) || byId.has(p.pere)));
      if (!target) return null;
      const parent = shuffle([byId.get(target.mere), byId.get(target.pere)].filter((p): p is Person => !!p))[0];
      // Les deux parents sont exclus des mauvaises réponses ; on reste dans la même génération
      const exclude = [target.id, target.mere, target.pere];
      const sameGeneration = everyone.filter((p) => generation(p) === generation(parent));
      let wrong = pickDistractors(parent, sameGeneration, exclude);
      if (wrong.length < 2) wrong = pickDistractors(parent, everyone, exclude);
      if (wrong.length < 2) return null;
      const withPhotos = [parent, ...wrong].every((p) => hasPhoto(p.id));
      const photo = (p: Person) => (withPhotos ? { photoUrl: getPhotoUrl(p.id) } : {});
      const role = parent.id === target.mere ? 'la mère' : 'le père';
      const name = getFormattedName(target);
      return {
        type: 'FIND_PARENT',
        prompt: `Trouvez le père ou la mère de ${name}`,
        options: shuffle([
          { label: getFormattedName(parent), ...photo(parent), isCorrect: true, explanation: `${getFormattedName(parent)} est ${role} de ${name}.` },
          ...wrong.map((d) => ({ label: getFormattedName(d), ...photo(d), isCorrect: false, explanation: `${getFormattedName(d)} n'est pas un des parents de ${name}.` })),
        ]),
        correctAnswerLabel: getFormattedName(parent),
      };
    },

    COUNT_CHILDREN: () => {
      const target = take('cc', targets.filter((p) => byId.has(p.conjoint)));
      if (!target) return null;
      const spouse = byId.get(target.conjoint)!;
      used.add(`cc_${spouse.id}`); // pas deux fois le même couple
      const children = everyone.filter((c) => [c.mere, c.pere].some((id) => id === target.id || id === spouse.id));
      return {
        type: 'COUNT_CHILDREN',
        prompt: `Combien d'enfants ont ${getFormattedName(target)} et ${getFormattedName(spouse)} ?`,
        couplePhotos: [getPhotoUrl(target.id), getPhotoUrl(spouse.id)],
        correctAnswerLabel: `${children.length} enfant(s)`,
        childrenList: children,
        correctCount: children.length,
      };
    },
  };

  const types = Object.keys(builders) as QuestionType[];
  const generated: Question[] = [];
  const queue = shuffle(types); // chaque type au moins une fois

  for (let attempt = 0; attempt < 200 && generated.length < QUESTION_COUNT; attempt++) {
    const type = queue.shift() ?? shuffle(types)[0];
    if (type === 'ORDER_BY_AGE' && generated.filter((q) => q.type === type).length >= 2) continue;
    const question = builders[type]();
    if (question) generated.push(question);
  }

  return shuffle(generated);
}
