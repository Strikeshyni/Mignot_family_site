import type { Person } from '../types/types';
import { getFormattedName, getPhotoUrl, hasPhoto } from './helper';

export type QuestionType =
  | 'MATCH_PHOTO'
  | 'MATCH_NAME'
  | 'FIND_PARENT'
  | 'COUNT_CHILDREN'
  | 'ORDER_BY_AGE'
  | 'FIND_HOUSE'
  | 'GRANDPARENT'
  | 'INTRUDER'
  | 'RELATIONSHIP'
  | 'MAIDEN_NAME'
  | 'SAME_BIRTHDAY'
  | 'YOUNGEST'
  | 'BIG_COUNT'
  | 'ASK_AGE'
  | 'BIRTH_MONTH';

export interface Option {
  label: string;
  photoUrl?: string;
  isCorrect: boolean;
  explanation: string;
}

export interface SelectOption {
  value: string;
  label: string;
}

export interface Question {
  type: QuestionType;
  prompt: string;
  photoUrl?: string;
  couplePhotos?: [string, string];
  options?: Option[];
  selectOptions?: SelectOption[];
  targetName?: string;
  targetBirthDate?: string;
  correctAnswerLabel: string;
  itemsToOrder?: Person[];
  correctOrderIds?: string[];
  childrenList?: Person[];
  correctCount?: number;
}

const QUESTION_COUNT = 10;
const CURRENT_YEAR = new Date().getFullYear();

const MONTHS_FR: SelectOption[] = [
  { value: '1', label: 'Janvier' },
  { value: '2', label: 'Février' },
  { value: '3', label: 'Mars' },
  { value: '4', label: 'Avril' },
  { value: '5', label: 'Mai' },
  { value: '6', label: 'Juin' },
  { value: '7', label: 'Juillet' },
  { value: '8', label: 'Août' },
  { value: '9', label: 'Septembre' },
  { value: '10', label: 'Octobre' },
  { value: '11', label: 'Novembre' },
  { value: '12', label: 'Décembre' },
];

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function parseDayMonth(jourMois?: string): { day?: number; month?: number } {
  if (!jourMois) return {};
  const [dStr, mStr] = jourMois.split(/[-/]/);
  const day = parseInt(dStr, 10);
  const month = parseInt(mStr, 10);
  return {
    day: Number.isFinite(day) && day >= 1 && day <= 31 ? day : undefined,
    month: Number.isFinite(month) && month >= 1 && month <= 12 ? month : undefined,
  };
}

function birthTime(p: Person): number {
  const { day, month } = parseDayMonth(p.jourMoisNaissance);
  return new Date(parseInt(p.dateNaissance, 10) || 0, (month || 1) - 1, day || 1).getTime();
}

function getAgeInCurrentYear(p: Person, refDate = new Date()): number | null {
  const year = parseInt(p.dateNaissance, 10);
  if (!Number.isFinite(year) || year <= 0 || year > refDate.getFullYear()) return null;

  const { day, month } = parseDayMonth(p.jourMoisNaissance);
  let age = refDate.getFullYear() - year;

  if (month) {
    const currentMonth = refDate.getMonth() + 1;
    const currentDay = refDate.getDate();
    if (currentMonth < month || (currentMonth === month && day && currentDay < day)) {
      age -= 1;
    }
  }

  return age >= 0 ? age : null;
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

export function generateQuestions(everyone: Person[]): Question[] {
  const flagged = everyone.filter((p) => p.quizz);
  const targets = (flagged.length >= 5 ? flagged : everyone).filter((p) => p.prenom);
  const byId = new Map(everyone.map((p) => [p.id, p]));
  const used = new Set<string>();
  const nameCount = new Map<string, number>();
  everyone.forEach((p) => nameCount.set(getFormattedName(p), (nameCount.get(getFormattedName(p)) ?? 0) + 1));
  const uniqueName = (p: Person) => nameCount.get(getFormattedName(p)) === 1;

  const take = (prefix: string, candidates: Person[]): Person | undefined => {
    const target = shuffle(candidates.filter((p) => uniqueName(p) && !used.has(`${prefix}_${p.id}`)))[0];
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

  const parentsOf = (p: Person) => [byId.get(p.mere), byId.get(p.pere)].filter((x): x is Person => !!x);
  const childrenOf = (...ids: string[]) => everyone.filter((c) => ids.includes(c.mere) || ids.includes(c.pere));
  const coupleChildren = (a: string, b: string) =>
    childrenOf(a, b).filter((c) => [c.mere, c.pere].every((id) => !id || id === a || id === b));
  const areSiblings = (a: Person, b: Person) =>
    a.id !== b.id && ((!!a.mere && a.mere === b.mere) || (!!a.pere && a.pere === b.pere));
  const sameBirthDate = (a: Person, b: Person) =>
    !!a.jourMoisNaissance && a.dateNaissance === b.dateNaissance && a.jourMoisNaissance === b.jourMoisNaissance;
  const areTwins = (a: Person, b: Person) => areSiblings(a, b) && sameBirthDate(a, b);

  const choices = (right: string, wrong: string[], explanation: string): Option[] =>
    shuffle([
      { label: right, isCorrect: true, explanation },
      ...wrong.map((label) => ({ label, isCorrect: false, explanation: `Non, ce n'est pas « ${label} ».` })),
    ]);

  const RELATIONS: { test: (a: Person, b: Person) => boolean; male: string; female: string }[] = [
    { male: 'son frère', female: 'sa sœur', test: areSiblings },
    {
      male: 'son cousin germain',
      female: 'sa cousine germaine',
      test: (a, b) => !areSiblings(a, b) && parentsOf(a).some((x) => parentsOf(b).some((y) => areSiblings(x, y))),
    },
    { male: 'son oncle', female: 'sa tante', test: (a, b) => parentsOf(b).some((x) => areSiblings(a, x)) },
    { male: 'son neveu', female: 'sa nièce', test: (a, b) => parentsOf(a).some((x) => areSiblings(b, x)) },
    { male: 'son grand-père', female: 'sa grand-mère', test: (a, b) => parentsOf(b).some((x) => x.mere === a.id || x.pere === a.id) },
  ];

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
          ...wrong.map((d) => ({
            label: getFormattedName(d),
            photoUrl: getPhotoUrl(d.id),
            isCorrect: false,
            explanation: `Vous avez choisi ${getFormattedName(d)}.`,
          })),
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
          ...wrong.map((d) => ({
            label: getFormattedName(d),
            isCorrect: false,
            explanation: `Ce n'est pas ${getFormattedName(d)}.`,
          })),
        ]),
        correctAnswerLabel: name,
      };
    },

    FIND_PARENT: () => {
      const target = take('fp', targets.filter((p) => byId.has(p.mere) || byId.has(p.pere)));
      if (!target) return null;
      const parentPool = [byId.get(target.mere), byId.get(target.pere)].filter((p): p is Person => !!p && hasPhoto(p.id));
      const parent = shuffle(parentPool)[0];
      if (!parent) return null;
      const exclude = [target.id, target.mere, target.pere];
      const sameGeneration = everyone.filter((p) => generation(p) === generation(parent) && hasPhoto(p.id));
      let wrong = pickDistractors(parent, sameGeneration, exclude);
      if (wrong.length < 2) {
        wrong = pickDistractors(parent, everyone.filter((p) => hasPhoto(p.id)), exclude);
      }
      if (wrong.length < 2) return null;
      const role = parent.id === target.mere ? 'la mère' : 'le père';
      const name = getFormattedName(target);
      return {
        type: 'FIND_PARENT',
        prompt: `Trouvez le père ou la mère de ${name}`,
        options: shuffle([
          {
            label: getFormattedName(parent),
            photoUrl: getPhotoUrl(parent.id),
            isCorrect: true,
            explanation: `${getFormattedName(parent)} est ${role} de ${name}.`,
          },
          ...wrong.map((d) => ({
            label: getFormattedName(d),
            photoUrl: getPhotoUrl(d.id),
            isCorrect: false,
            explanation: `${getFormattedName(d)} n'est pas un des parents de ${name}.`,
          })),
        ]),
        correctAnswerLabel: getFormattedName(parent),
      };
    },

    COUNT_CHILDREN: () => {
      const target = take('cc', targets.filter((p) => byId.has(p.conjoint)));
      if (!target) return null;
      const spouse = byId.get(target.conjoint)!;
      used.add(`cc_${spouse.id}`);
      const children = coupleChildren(target.id, spouse.id);
      return {
        type: 'COUNT_CHILDREN',
        prompt: `Combien d'enfants ont ${getFormattedName(target)} et ${getFormattedName(spouse)} ?`,
        couplePhotos: [getPhotoUrl(target.id), getPhotoUrl(spouse.id)],
        correctAnswerLabel: `${children.length} enfant(s)`,
        childrenList: children,
        correctCount: children.length,
      };
    },

    GRANDPARENT: () => {
      const target = take('gp', targets.filter((p) => parentsOf(p).some((x) => parentsOf(x).length)));
      if (!target) return null;
      const parent = shuffle(parentsOf(target).filter((x) => parentsOf(x).length))[0];
      const grandparent = shuffle(parentsOf(parent))[0];
      const female = grandparent.id === parent.mere;
      const side = parent.id === target.mere ? 'maternel' : 'paternel';
      const role = female ? `grand-mère ${side}le` : `grand-père ${side}`;
      let wrong = pickDistractors(grandparent, everyone.filter((p) => generation(p) === generation(grandparent)), [target.id]);
      if (wrong.length < 2) wrong = pickDistractors(grandparent, everyone, [target.id, parent.id]);
      if (wrong.length < 2) return null;
      const name = getFormattedName(target);
      const answer = getFormattedName(grandparent);
      return {
        type: 'GRANDPARENT',
        prompt: `Qui est ${female ? 'la' : 'le'} ${role} de ${name} ?`,
        options: choices(answer, wrong.map(getFormattedName), `${answer} est bien ${female ? 'la' : 'le'} ${role} de ${name}.`),
        correctAnswerLabel: answer,
      };
    },

    INTRUDER: () => {
      const parent = take('in', targets.filter((p) => byId.has(p.conjoint) && coupleChildren(p.id, p.conjoint).length >= 3));
      if (!parent) return null;
      used.add(`in_${parent.conjoint}`);
      const spouse = byId.get(parent.conjoint)!;
      const children = coupleChildren(parent.id, spouse.id).filter((c) => hasPhoto(c.id));
      const distinct = new Map(shuffle(children).map((c) => [getFormattedName(c), c]));
      const shown = shuffle([...distinct.values()]).slice(0, 3);
      if (shown.length < 3) return null;
      const taken = new Set(shown.map(getFormattedName));
      const others = targets.filter(
        (p) =>
          hasPhoto(p.id) &&
          generation(p) === generation(children[0]) &&
          parentsOf(p).length &&
          !childrenOf(parent.id, spouse.id).includes(p) &&
          !taken.has(getFormattedName(p))
      );
      const cousins = others.filter((p) => children.some((c) => RELATIONS[1].test(c, p)));
      const intruder = shuffle(cousins.length ? cousins : others)[0];
      if (!intruder) return null;
      const couple = `${getFormattedName(parent)} et ${getFormattedName(spouse)}`;
      const answer = getFormattedName(intruder);
      return {
        type: 'INTRUDER',
        prompt: `Trouvez l'intrus : qui n'est PAS un enfant de ${couple} ?`,
        options: shuffle([
          {
            label: answer,
            photoUrl: getPhotoUrl(intruder.id),
            isCorrect: true,
            explanation: `Bien vu, ${answer} n'est pas leur enfant.`,
          },
          ...shown.map((c) => ({
            label: getFormattedName(c),
            photoUrl: getPhotoUrl(c.id),
            isCorrect: false,
            explanation: `${getFormattedName(c)} est bien un de leurs enfants.`,
          })),
        ]),
        correctAnswerLabel: answer,
      };
    },

    RELATIONSHIP: () => {
      const people = targets.filter((p) => uniqueName(p) && hasPhoto(p.id) && (p.sexe === 'H' || p.sexe === 'F'));
      for (const relation of shuffle(RELATIONS)) {
        for (const a of shuffle(people)) {
          const b = shuffle(targets.filter((x) => uniqueName(x) && relation.test(a, x)))[0];
          if (!b || used.has(`rel_${a.id}_${b.id}`)) continue;
          used.add(`rel_${a.id}_${b.id}`);
          const word = (r: (typeof RELATIONS)[number]) => (a.sexe === 'F' ? r.female : r.male);
          const wrong = shuffle(RELATIONS.filter((r) => r !== relation && !r.test(a, b)))
            .slice(0, 2)
            .map(word);
          return {
            type: 'RELATIONSHIP',
            prompt: `Pour ${getFormattedName(b)}, qui est cette personne ?`,
            photoUrl: getPhotoUrl(a.id),
            options: choices(
              word(relation),
              wrong,
              `Cette personne est ${getFormattedName(a)}, pour ${getFormattedName(b)} c'est ${word(relation)}.`
            ),
            correctAnswerLabel: word(relation),
          };
        }
      }
      return null;
    },

    MAIDEN_NAME: () => {
      const married = (p: Person) => {
        const husband = byId.get(p.conjoint);
        return (
          p.sexe === 'F' &&
          !!p.nomNaissance &&
          !!husband?.nomNaissance &&
          !p.divorced &&
          !husband.divorced &&
          husband.nomNaissance !== p.nomNaissance
        );
      };
      const woman = take('mdn', targets.filter(married));
      if (!woman) return null;
      const husbandName = byId.get(woman.conjoint)!.nomNaissance;
      const names = Array.from(new Set(everyone.filter(married).map((p) => p.nomNaissance)));
      const wrong = shuffle(names.filter((n) => n !== woman.nomNaissance && n !== husbandName)).slice(0, 2);
      if (wrong.length < 2) return null;
      const name = `${woman.prenom} ${husbandName}`;
      return {
        type: 'MAIDEN_NAME',
        prompt: `Quel est le nom de naissance de ${name} ?`,
        ...(hasPhoto(woman.id) && { photoUrl: getPhotoUrl(woman.id) }),
        options: choices(woman.nomNaissance, wrong, `${name} est née ${woman.nomNaissance}.`),
        correctAnswerLabel: woman.nomNaissance,
      };
    },

    SAME_BIRTHDAY: () => {
      const living = targets.filter((p) => p.jourMoisNaissance && !p.dateDeces);
      const matches = (a: Person) =>
        living.filter((b) => b.id !== a.id && b.jourMoisNaissance === a.jourMoisNaissance && !areTwins(a, b));
      const target = take('bd', living.filter((p) => matches(p).length));
      if (!target) return null;
      const twinOfDay = shuffle(matches(target))[0];
      used.add(`bd_${twinOfDay.id}`);
      const wrong = pickDistractors(
        twinOfDay,
        living.filter((p) => p.jourMoisNaissance !== target.jourMoisNaissance),
        [target.id]
      );
      if (wrong.length < 2) return null;
      const name = getFormattedName(target);
      const answer = getFormattedName(twinOfDay);
      return {
        type: 'SAME_BIRTHDAY',
        prompt: `Qui fête son anniversaire le même jour que ${name} (${target.jourMoisNaissance}) ?`,
        options: choices(
          answer,
          wrong.map(getFormattedName),
          `${answer} est aussi né${twinOfDay.sexe === 'F' ? 'e' : ''} un ${target.jourMoisNaissance}.`
        ),
        correctAnswerLabel: answer,
      };
    },

    YOUNGEST: () => {
      const living = targets.filter((p) => p.dateNaissance && p.jourMoisNaissance && !p.dateDeces);
      const first = take('yg', living);
      if (!first) return null;
      const picked = [first];
      for (const p of shuffle(living.filter((x) => generation(x) === generation(first)))) {
        if (picked.length === 3) break;
        if (picked.every((o) => birthTime(o) !== birthTime(p) && getFormattedName(o) !== getFormattedName(p))) picked.push(p);
      }
      if (picked.length < 3) return null;
      const youngest = [...picked].sort((a, b) => birthTime(b) - birthTime(a))[0];
      const answer = getFormattedName(youngest);
      const dates = picked.map((p) => `${p.prenom} ${p.jourMoisNaissance}/${p.dateNaissance}`).join(', ');
      return {
        type: 'YOUNGEST',
        prompt: 'Qui est le plus jeune ?',
        options: choices(
          answer,
          picked.filter((p) => p !== youngest).map(getFormattedName),
          `${answer} est ${youngest.sexe === 'F' ? 'la' : 'le'} plus jeune (${dates}).`
        ),
        correctAnswerLabel: `${answer} (${dates})`,
      };
    },

    BIG_COUNT: () => {
      const next = (people: Person[]) => (people.length ? childrenOf(...people.map((p) => p.id)) : []);
      const found = targets
        .filter((p) => byId.has(p.conjoint))
        .flatMap((p) => {
          const grandchildren = next(childrenOf(p.id, p.conjoint));
          return [
            { p, word: 'petits-enfants', count: grandchildren.length },
            { p, word: 'arrière-petits-enfants', count: next(grandchildren).length },
          ];
        })
        .filter(
          (x) =>
            x.count >= 4 &&
            uniqueName(x.p) &&
            uniqueName(byId.get(x.p.conjoint)!) &&
            !used.has(`big_${x.p.id}`)
        );
      const pick = shuffle(found)[0];
      if (!pick) return null;
      const spouse = byId.get(pick.p.conjoint)!;
      used.add(`big_${pick.p.id}`).add(`big_${spouse.id}`);

      const step = Math.max(2, Math.round(pick.count * 0.2));
      const candidateOffsets = shuffle([-3, -2, -1, 1, 2, 3]);
      const wrongSet = new Set<string>();
      for (const k of candidateOffsets) {
        if (wrongSet.size === 3) break;
        const val = pick.count + k * step;
        if (val > 0 && val !== pick.count) wrongSet.add(String(val));
      }
      let fallback = 1;
      while (wrongSet.size < 3) {
        const val = pick.count + fallback * (fallback % 2 === 0 ? 1 : -1);
        if (val > 0 && val !== pick.count) wrongSet.add(String(val));
        fallback += 1;
      }

      const rightLabel = String(pick.count);
      return {
        type: 'BIG_COUNT',
        prompt: `Combien ${pick.word === 'petits-enfants' ? 'de ' : "d'"}${pick.word} ont ${getFormattedName(pick.p)} et ${getFormattedName(spouse)} ?`,
        options: choices(rightLabel, [...wrongSet], `Ils ont ${pick.count} ${pick.word}.`),
        correctAnswerLabel: `${pick.count} ${pick.word}`,
      };
    },

    ASK_AGE: () => {
      const candidates = targets.filter((p) => !p.dateDeces && hasPhoto(p.id) && getAgeInCurrentYear(p) !== null);
      const target = take('age', candidates);
      if (!target) return null;

      const age = getAgeInCurrentYear(target)!;
      const name = getFormattedName(target);
      const wrongAges = new Set<number>();

      const deltas = shuffle([-5, -3, -2, -1, 1, 2, 3, 5, 8]);
      for (const d of deltas) {
        if (wrongAges.size === 3) break;
        const candidateAge = age + d;
        if (candidateAge >= 1 && candidateAge !== age) {
          wrongAges.add(candidateAge);
        }
      }
      let offset = 1;
      while (wrongAges.size < 3) {
        const candidateAge = age + offset;
        if (candidateAge >= 1 && candidateAge !== age) wrongAges.add(candidateAge);
        offset += 1;
      }

      const formatAge = (n: number) => `${n} an${n > 1 ? 's' : ''}`;
      const rightLabel = formatAge(age);
      const wrongLabels = [...wrongAges].map(formatAge);

      return {
        type: 'ASK_AGE',
        prompt: `Quel âge a ${name} ?`,
        photoUrl: getPhotoUrl(target.id),
        options: choices(
          rightLabel,
          wrongLabels,
          `${name} a ${rightLabel} (né${target.sexe === 'F' ? 'e' : ''} en ${target.dateNaissance}${target.jourMoisNaissance ? `, le ${target.jourMoisNaissance}` : ''}).`
        ),
        correctAnswerLabel: rightLabel,
      };
    },

    BIRTH_MONTH: () => {
      const candidates = targets.filter((p) => hasPhoto(p.id) && parseDayMonth(p.jourMoisNaissance).month !== undefined);
      const target = take('bm', candidates);
      if (!target) return null;

      const { month } = parseDayMonth(target.jourMoisNaissance);
      const monthObj = MONTHS_FR.find((m) => m.value === String(month))!;
      const name = getFormattedName(target);

      return {
        type: 'BIRTH_MONTH',
        prompt: `Quel est le mois de naissance de ${name} ?`,
        photoUrl: getPhotoUrl(target.id),
        selectOptions: MONTHS_FR,
        correctAnswerLabel: monthObj.label,
        targetName: name,
        targetBirthDate: `${target.jourMoisNaissance.slice(0, 2)} ${monthObj.label} ${target.dateNaissance}`,
      };
    },
  };

  const types = Object.keys(builders) as QuestionType[];
  const generated: Question[] = [];
  const queue = shuffle(types);

  for (let attempt = 0; attempt < 250 && generated.length < QUESTION_COUNT; attempt++) {
    const type = queue.shift() ?? shuffle(types)[0];
    if (type === 'ORDER_BY_AGE' && generated.filter((q) => q.type === type).length >= 2) continue;
    const question = builders[type]();
    if (question) generated.push(question);
  }

  return shuffle(generated);
}