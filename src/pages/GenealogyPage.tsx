import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Person } from '../types/types';
import {
  getFormattedName,
  getFormattedDateAndAge,
  getPhotoUrl,
  FALLBACK_SILHOUETTE,
  setFamilyPhotos,
} from '../utils/helper';
import { sendPersonDeletionRequest, hasFamilyPhoto, loadFamilyPhotos } from '../utils/genealogyApi';
import '../styles/GenealogyPage.css';
import SuggestionForm from '../components/SuggestionForm';

interface Props {
  persons: Person[];
  isUnlocked: boolean;
  onDataUpdated: () => Promise<void>;
}

const FOCUS_DIMMED_OPACITY = 0.7;
const CARD_WIDTH = 140; // dimensions utilisées par le calcul historique des unités familiales
const SPOUSE_GAP = 30;
const UNIT_GAP = 30;
const NODE_DIAMETER = 140;
const NODE_RADIUS = NODE_DIAMETER / 2;
const PHOTO_DIAMETER = 60;
const PHOTO_RADIUS = PHOTO_DIAMETER / 2;
const TEXT_WIDTH = NODE_DIAMETER - 35;
const MIN_SCALE = 0.05;
const MAX_SCALE = 2;
const MOBILE_BREAKPOINT = 800; // même valeur que dans GenealogyPage.css
const PANEL_WIDTH = 360;
const SHEET_RATIO = 0.48; // hauteur du panneau replié sur mobile (voir CSS)

type Transform = { x: number; y: number; scale: number };

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

function parseLastModified(value?: string): Date | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}
function formatLastModified(value?: string): string {
  const date = parseLastModified(value);
  return date ? new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(date) : 'Date de dernière modification inconnue';
}
function isOlderThanOneYear(value?: string): boolean {
  const date = parseLastModified(value);
  if (!date) return false;
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
  return date < oneYearAgo;
}

const clampScale = (s: number) => Math.max(MIN_SCALE, Math.min(s, MAX_SCALE));

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

let measureCtx: CanvasRenderingContext2D | null = null;
function truncate(text: string, font: string): string {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text;
  measureCtx.font = font;
  if (measureCtx.measureText(text).width <= TEXT_WIDTH) return text;
  let t = text;
  while (t.length > 1 && measureCtx.measureText(`${t}…`).width > TEXT_WIDTH) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

export default function GenealogyPage({ persons, isUnlocked, onDataUpdated }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [selectedPerson, setSelectedPerson] = useState<Person | null>(null);
  const [history, setHistory] = useState<Person[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'circular' | 'tree'>(() => { try { return localStorage.getItem('genealogy-view-mode') === 'tree' ? 'tree' : 'circular'; } catch { return 'circular'; } });
  const changeViewMode = (mode: 'circular' | 'tree') => { setViewMode(mode); try { localStorage.setItem('genealogy-view-mode', mode); } catch { /* stockage indisponible */ } setSelectedPerson(null); setHistory([]); setExpanded(false); };
  // null : formulaire fermé ; '' : ouvert sans personne ; sinon l'ID présélectionné
  const [suggestionFor, setSuggestionFor] = useState<string | null>(null);
  const [suggestionMode, setSuggestionMode] = useState<'modification' | 'ajout'>('modification');
  useEffect(() => {
    const openForm = (event: Event) => {
      const mode = (event as CustomEvent<{ mode?: 'modification' | 'ajout' }>).detail?.mode;
      setSuggestionMode(mode === 'ajout' ? 'ajout' : 'modification');
      setSuggestionFor('');
    };
    window.addEventListener('open-person-form', openForm);
    return () => window.removeEventListener('open-person-form', openForm);
  }, []);
  const [photoVersion, setPhotoVersion] = useState(0);
  const requestedPhotoIds = useRef(new Set<string>());
  const requestedEntouragePhotoIds = useRef(new Set<string>());
  const loadedPhotoIds = useRef(new Set<string>());
  const [photoProgress, setPhotoProgress] = useState({ loaded: 0, total: 0 });

  const handlePhotoBatch = useCallback((photos: Record<string, string>) => {
    setFamilyPhotos(photos);
    Object.keys(photos).forEach(id => loadedPhotoIds.current.add(id));
    setPhotoProgress(progress => ({ ...progress, loaded: loadedPhotoIds.current.size }));
  }, []);

  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, scale: 0.8 });
  const [animate, setAnimate] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ cx: 0, cy: 0, dist: 0, start: transform, moved: false, tapId: '' });

  useEffect(() => {
    requestedPhotoIds.current.clear();
    requestedEntouragePhotoIds.current.clear();
    loadedPhotoIds.current.clear();
    setPhotoProgress({ loaded: 0, total: 0 });
  }, [isUnlocked]);

  useEffect(() => {
    const refresh = () => setPhotoVersion(v => v + 1);
    window.addEventListener('family-photos-updated', refresh);
    window.addEventListener('family-photo-manifest-ready', refresh);
    return () => { window.removeEventListener('family-photos-updated', refresh); window.removeEventListener('family-photo-manifest-ready', refresh); };
  }, []);

  useEffect(() => {
    if (!isUnlocked) return;
    const total = persons.filter(person => hasFamilyPhoto(person.id)).length;
    setPhotoProgress({ loaded: loadedPhotoIds.current.size, total });
  }, [persons, isUnlocked, photoVersion]);

  useEffect(() => {
    if (!isUnlocked) {
      requestedPhotoIds.current.clear();
      return;
    }
    // Télécharge toutes les photos dans l'ordre des personnes de l'arbre,
    // par lots successifs ; le cache IndexedDB évite de retélécharger celles inchangées.
    const ids = persons
      .map(person => person.id)
      .filter(id => hasFamilyPhoto(id) && !requestedPhotoIds.current.has(id));
    if (!ids.length) return;
    ids.forEach(id => requestedPhotoIds.current.add(id));
    void loadFamilyPhotos(ids, handlePhotoBatch).catch(error => {
      ids.forEach(id => requestedPhotoIds.current.delete(id));
      console.error('Chargement des photos familiales impossible :', error);
    });
  }, [persons, isUnlocked, photoVersion, handlePhotoBatch]);

  const personMap = useMemo(() => new Map(persons.map(p => [p.id, p])), [persons]);

  // Garde la fiche ouverte synchronisée avec les données actualisées, sans la fermer.
  useEffect(() => {
    setSelectedPerson(current => current ? personMap.get(current.id) ?? null : null);
    setHistory(current => current.map(person => personMap.get(person.id)).filter((person): person is Person => Boolean(person)));
  }, [personMap]);
  

  const getDisplayName = (p: Person): string => {
    if (!p) return '';
    if (!isUnlocked) return p.prenom;
    const isFemale = isUnlocked && p.sexe?.toUpperCase() === 'F';
    const spouse = p.conjoint ? personMap.get(p.conjoint) : undefined;
    const isDivorced = p.divorced;

    if (isFemale && spouse && !isDivorced) {
      const husbandNom = spouse.nomNaissance;
      const birthName = p.nomNaissance;
      if (husbandNom) {
        return `${p.prenom} ${husbandNom}${birthName ? ` née ${birthName}` : ''}`;
      }
    }
    return getFormattedName(p);
  };

  const closeFamily = useMemo(() => {
    const ids = new Set<string>();
    if (!selectedPerson) return ids;
    const pId = selectedPerson.id;
    ids.add(pId);
    
    if (selectedPerson.conjoint) ids.add(selectedPerson.conjoint);
    if (selectedPerson.mere) ids.add(selectedPerson.mere);
    if (selectedPerson.pere) ids.add(selectedPerson.pere);

    let hasGrandChildren = false;
    const children = persons.filter(c => c.mere === pId || c.pere === pId);
    children.forEach(c => {
      ids.add(c.id);
      const grandChildren = persons.filter(gc => gc.mere === c.id || gc.pere === c.id);
      if (grandChildren.length > 0) hasGrandChildren = true;
      grandChildren.forEach(gc => ids.add(gc.id));
    });

    if (!hasGrandChildren) {
      persons.forEach(other => {
        if (other.id !== pId && 
           ((selectedPerson.mere && (other.mere === selectedPerson.mere || other.pere === selectedPerson.mere)) ||
            (selectedPerson.pere && (other.mere === selectedPerson.pere || other.pere === selectedPerson.pere)))) {
            ids.add(other.id);
        }
      });
    }
    return ids;
  }, [selectedPerson, persons]);

  const getOpacity = (pId: string) => {
    if (selectedPerson) return closeFamily.has(pId) ? 1 : FOCUS_DIMMED_OPACITY;
    return 1;
  };

  const layout = useMemo(() => {
    const personChildren = new Map<string, Person[]>();
    persons.forEach(p => {
      [p.mere, p.pere].forEach(parentId => {
        if (parentId && personMap.has(parentId)) {
          if (!personChildren.has(parentId)) personChildren.set(parentId, []);
          if (!personChildren.get(parentId)!.some(child => child.id === p.id)) {
            personChildren.get(parentId)!.push(p);
          }
        }
      });
    });

    const units = new Map<string, any>();
    const personToUnit = new Map<string, any>();

    // 1. Création des Unités Familiales
    persons.forEach(p => {
      if (personToUnit.has(p.id)) return;
      if (p.conjoint && personMap.has(p.conjoint)) {
        const spouse = personMap.get(p.conjoint)!;
        if (personToUnit.has(spouse.id)) {
          const u = { id: `single::${p.id}`, members: [p], children: [], isRoot: true, width: 0, x: 0, level: 0, childrenTotalWidth: 0 };
          units.set(u.id, u);
          personToUnit.set(p.id, u);
        } else {
          const unitKey = [p.id, spouse.id].sort().join('::');
          const u = { id: unitKey, members: [p, spouse], children: [], isRoot: true, width: 0, x: 0, level: 0, childrenTotalWidth: 0 };
          units.set(unitKey, u);
          personToUnit.set(p.id, u);
          personToUnit.set(spouse.id, u);
        }
      } else {
        const unitKey = `single::${p.id}`;
        const u = { id: unitKey, members: [p], children: [], isRoot: true, width: 0, x: 0, level: 0, childrenTotalWidth: 0 };
        units.set(unitKey, u);
        personToUnit.set(p.id, u);
      }
    });

    units.forEach(u => {
      const childUnits = new Set<any>();
      u.members.forEach((m: Person) => {
        (personChildren.get(m.id) || []).forEach((c: Person) => {
          const cu = personToUnit.get(c.id);
          if (cu && cu !== u) {
            childUnits.add(cu);
            cu.isRoot = false;
          }
        });
      });
      u.children = Array.from(childUnits);
    });

    const queue = Array.from(units.values()).filter(u => u.isRoot).map(u => ({ u, lvl: 0 }));
    const visited = new Set();
    let queueIndex = 0;
    while (queueIndex < queue.length) {
      const { u, lvl } = queue[queueIndex++];
      if (visited.has(u)) continue;
      visited.add(u);
      u.level = lvl;
      u.children.forEach((c: any) => queue.push({ u: c, lvl: lvl + 1 }));
    }
    units.forEach(u => { if (!visited.has(u)) { u.level = 0; visited.add(u); } });

    const calculateWidth = (u: any) => {
      if (u.widthCalculated) return u.width;
      u.widthCalculated = true;
      u.ownWidth = u.members.length === 2 ? CARD_WIDTH * 2 + SPOUSE_GAP : CARD_WIDTH;
      let childrenTotalWidth = 0;
      u.children.forEach((c: any, idx: number) => {
        childrenTotalWidth += calculateWidth(c);
        if (idx < u.children.length - 1) childrenTotalWidth += UNIT_GAP;
      });
      u.childrenTotalWidth = childrenTotalWidth;
      u.width = Math.max(u.ownWidth, childrenTotalWidth);
      return u.width;
    };

    const roots = Array.from(units.values()).filter(u => u.isRoot);
    roots.forEach(r => calculateWidth(r));
    units.forEach(u => calculateWidth(u));

    let currentX = 0;
    const assignX = (u: any, leftBound: number) => {
      if (u.xAssigned) return;
      u.xAssigned = true;
      u.x = leftBound + u.width / 2;
      let childLeft = u.x - u.childrenTotalWidth / 2;
      u.children.forEach((c: any) => { assignX(c, childLeft); childLeft += c.width + UNIT_GAP; });
    };

    roots.forEach(r => { assignX(r, currentX); currentX += r.width + UNIT_GAP * 2; });
    units.forEach(u => { if (!u.xAssigned) { assignX(u, currentX); currentX += u.width + UNIT_GAP * 2; }});

    const memberX = new Map<string, number>();
    const levelMap = new Map<string, number>();
    const childrenByUnion = new Map<string, string[]>();
    const couples: any[] = []; // NOUVEAU: Extraction de tous les couples

    units.forEach(u => {
      if (u.members.length === 2) {
        const [m1, m2] = u.members;
        memberX.set(m1.id, u.x - SPOUSE_GAP / 2 - CARD_WIDTH);
        memberX.set(m2.id, u.x + SPOUSE_GAP / 2);
        levelMap.set(m1.id, u.level);
        levelMap.set(m2.id, u.level);
        
        // Ajout du couple, divorcé si l'un ou l'autre a la propriété à true
        couples.push({
          id1: m1.id,
          id2: m2.id,
          isDivorced: m1.divorced || m2.divorced,
          unionKey: [m1.id, m2.id].sort().join('::')
        });
      } else {
        const m = u.members[0];
        memberX.set(m.id, u.x - CARD_WIDTH / 2);
        levelMap.set(m.id, u.level);
      }
    });

    persons.forEach(p => {
      const parents = [p.mere, p.pere].filter(id => id && personMap.has(id)).sort();
      if (parents.length > 0) {
        const unionKey = parents.join('::');
        if (!childrenByUnion.has(unionKey)) childrenByUnion.set(unionKey, []);
        childrenByUnion.get(unionKey)!.push(p.id);
      }
    });

    return { memberX, levelMap, childrenByUnion, couples };
  }, [persons, personMap]);


  // --- DISPOSITION RADIALE : ancêtres au centre, puis alternance conjoints / descendants ---
  const radialLayout = useMemo(() => {
    const positions = new Map<string, { x: number; y: number; level: number }>();
    const personById = new Map(persons.map(person => [person.id, person]));
    const parentIdsOf = (person: Person) =>
      [person.mere, person.pere].filter((id): id is string => Boolean(id && personById.has(id)));

    // La génération est déterminée par la filiation biologique, pas par l'unité
    // de couple : un conjoint extérieur à la famille ne crée pas une génération.
    const depthById = new Map<string, number>();
    const getDepth = (person: Person, visiting = new Set<string>()): number => {
      const known = depthById.get(person.id);
      if (known !== undefined) return known;
      if (visiting.has(person.id)) return 0; // protège des filiations cycliques
      const parents = parentIdsOf(person);
      if (!parents.length) {
        depthById.set(person.id, 0);
        return 0;
      }
      const nextVisiting = new Set(visiting);
      nextVisiting.add(person.id);
      const depth = 1 + Math.max(...parents.map(id => {
        const parent = personById.get(id)!;
        return getDepth(parent, nextVisiting);
      }));
      depthById.set(person.id, depth);
      return depth;
    };
    persons.forEach(person => getDepth(person));

    const maxDepth = Math.max(0, ...depthById.values());
    // Les anneaux restent assez espacés pour éviter le contact des bulles,
    // sans conserver l'ancien grand vide entre générations.
    const nodeGap = NODE_DIAMETER + 10;
    const familyGap = 48;

    // Un conjoint sans filiation renseignée ne doit pas être pris pour un
    // ancêtre : on le rattache à l'anneau de la génération de son partenaire.
    const spouseDepthById = new Map<string, number>();
    persons.forEach(person => {
      const depth = depthById.get(person.id) ?? 0;
      const spouse = person.conjoint ? personById.get(person.conjoint) : undefined;
      if (!spouse || depth < 1) return;
      const ownParents = parentIdsOf(person).sort().join("::");
      const spouseParents = parentIdsOf(spouse).sort().join("::");
      if (ownParents !== spouseParents && (depthById.get(spouse.id) ?? 0) < depth) {
        spouseDepthById.set(spouse.id, Math.min(spouseDepthById.get(spouse.id) ?? depth, depth));
      }
    });
    let previousGenerationRadius = 0;

    // Les ancêtres biologiques restent regroupés au centre ; les conjoints
    // extérieurs, même sans parents connus, sont exclus de ce groupe.
    const ancestors = persons.filter(person =>
      depthById.get(person.id) === 0 && !spouseDepthById.has(person.id)
    );
    const ancestorUnits: Person[][] = [];
    const ancestorAssigned = new Set<string>();
    ancestors.forEach(person => {
      if (ancestorAssigned.has(person.id)) return;
      const spouse = person.conjoint ? personById.get(person.conjoint) : undefined;
      if (spouse && depthById.get(spouse.id) === 0 && !ancestorAssigned.has(spouse.id)) {
        ancestorUnits.push([person, spouse]);
        ancestorAssigned.add(spouse.id);
      } else {
        ancestorUnits.push([person]);
      }
      ancestorAssigned.add(person.id);
    });
    const ancestorWidth = ancestorUnits.reduce((sum, unit) =>
      sum + (unit.length === 2 ? NODE_DIAMETER * 2 + SPOUSE_GAP : NODE_DIAMETER), 0)
      + Math.max(0, ancestorUnits.length - 1) * familyGap;
    let ancestorCursor = -ancestorWidth / 2;
    ancestorUnits.forEach(unit => {
      const width = unit.length === 2 ? NODE_DIAMETER * 2 + SPOUSE_GAP : NODE_DIAMETER;
      const centerX = ancestorCursor + width / 2;
      unit.forEach((person, index) => {
        const x = unit.length === 2
          ? centerX + (index === 0 ? -(SPOUSE_GAP + NODE_DIAMETER) / 2 : (SPOUSE_GAP + NODE_DIAMETER) / 2)
          : centerX;
        positions.set(person.id, { x, y: 0, level: 0 });
      });
      ancestorCursor += width + familyGap;
    });

    for (let depth = 1; depth <= maxDepth; depth++) {
      const generation = persons.filter(person => depthById.get(person.id) === depth);
      const spouseIds = new Set<string>(
        persons.filter(person => spouseDepthById.get(person.id) === depth).map(person => person.id)
      );
      generation.forEach(person => {
        const spouse = person.conjoint ? personById.get(person.conjoint) : undefined;
        if (!spouse || spouse.id === person.id) return;
        const ownParents = parentIdsOf(person).sort().join("::");
        const spouseParents = parentIdsOf(spouse).sort().join("::");
        if (ownParents !== spouseParents && depthById.get(spouse.id) !== undefined
          && depthById.get(spouse.id)! <= depth) {
          spouseIds.add(spouse.id);
          positions.delete(spouse.id);
        }
      });

      // Les personnes biologiquement issues de la génération sont regroupées
      // par fratrie ; leurs conjoints sont ajoutés juste à côté sur le même anneau.
      const siblingMap = new Map<string, Person[]>();
      generation.forEach(person => {
        if (spouseIds.has(person.id)) return;
        const key = parentIdsOf(person).sort().join("::") || `root::${person.id}`;
        if (!siblingMap.has(key)) siblingMap.set(key, []);
        siblingMap.get(key)!.push(person);
      });

      const familyGroups = Array.from(siblingMap.entries()).map(([key, siblings]) => {
        const blocks: Person[][] = [];
        const assigned = new Set<string>();
        [...siblings].sort((a, b) => a.id.localeCompare(b.id)).forEach(person => {
          if (assigned.has(person.id)) return;
          const spouse = person.conjoint ? personById.get(person.conjoint) : undefined;
          const sameParents = spouse
            && parentIdsOf(spouse).sort().join("::") === parentIdsOf(person).sort().join("::");
          const belongsBesidePartner = spouse && (
            sameParents && depthById.get(spouse.id) === depth
            || spouseDepthById.get(spouse.id) === depth
          );
          if (belongsBesidePartner && !assigned.has(spouse.id)) {
            blocks.push([person, spouse]);
            assigned.add(spouse.id);
          } else {
            blocks.push([person]);
          }
          assigned.add(person.id);
        });
        const widths = blocks.map(block => block.length === 2
          ? NODE_DIAMETER * 2 + SPOUSE_GAP : NODE_DIAMETER);
        const width = widths.reduce((sum, value) => sum + value, 0)
          + Math.max(0, blocks.length - 1) * 12;
        const parentPoints = siblings.flatMap(person => parentIdsOf(person))
          .map(id => positions.get(id))
          .filter((point): point is { x: number; y: number; level: number } => Boolean(point));
        const angleX = parentPoints.reduce((sum, point) =>
          sum + point.x / (Math.hypot(point.x, point.y) || 1), 0);
        const angleY = parentPoints.reduce((sum, point) =>
          sum + point.y / (Math.hypot(point.x, point.y) || 1), 0);
        const targetAngle = parentPoints.length ? Math.atan2(angleY, angleX) : Number.NaN;

        // Pour le premier anneau, les enfants des ancêtres ne doivent pas
        // former un seul paquet au même endroit : chaque fratrie/couple devient
        // un groupe indépendant réparti sur tout le cercle.
        if (depth === 1) {
          return blocks.map((block, index) => ({
            key: `${key}::first-child::${block[0].id}`,
            siblings: block,
            blocks: [block],
            widths: [widths[index]],
            width: widths[index],
            targetAngle: Number.NaN,
          }));
        }
        return [{ key, siblings, blocks, widths, width, targetAngle }];
      }).flat();

      familyGroups.sort((a, b) => {
        if (Number.isFinite(a.targetAngle) && Number.isFinite(b.targetAngle)) {
          return a.targetAngle - b.targetAngle || a.key.localeCompare(b.key);
        }
        if (Number.isFinite(a.targetAngle)) return -1;
        if (Number.isFinite(b.targetAngle)) return 1;
        return a.key.localeCompare(b.key);
      });

      const totalArcWidth = familyGroups.reduce((sum, group) => sum + group.width, 0)
        + familyGap * familyGroups.length;
      const generationRadiusNeeded = (totalArcWidth * 1.2) / (2 * Math.PI);
      // Un seul anneau par génération : les conjoints occupent un emplacement
      // adjacent à leur partenaire au lieu d'avoir leur propre cercle intérieur.
      const generationRadius = Math.max(
        previousGenerationRadius + nodeGap,
        generationRadiusNeeded,
      );

      // Répartit d'abord les familles sur le cercle des descendants, en gardant
      // chaque fratrie groupée et orientée vers la position moyenne de ses parents.
      const firstGroupArc = familyGroups.length && totalArcWidth > 0
        ? ((familyGroups[0].width + familyGap) / totalArcWidth) * Math.PI * 2
        : 0;
      // Le premier groupe est placé dans l'axe de ses parents ; les suivants
      // suivent le même ordre circulaire, avec un espacement renforcé.
      let angleCursor = Number.isFinite(familyGroups[0]?.targetAngle)
        ? familyGroups[0].targetAngle - firstGroupArc / 2
        : -Math.PI / 2;
      familyGroups.forEach(group => {
        // Répartit les groupes sur 360° : l'ancienne conversion largeur/rayon
        // laissait un arc inutilisé et concentrait visuellement les familles.
        const groupArc = totalArcWidth > 0
          ? ((group.width + familyGap) / totalArcWidth) * Math.PI * 2
          : (Math.PI * 2) / Math.max(1, familyGroups.length);
        // Sur la dernière génération, chaque fratrie est centrée dans l'axe
        // de ses parents : les petits-enfants se retrouvent face à leur famille.
        const groupCenter = depth === maxDepth && Number.isFinite(group.targetAngle)
          ? group.targetAngle
          : angleCursor + groupArc / 2;
        let consumed = 0;
        group.blocks.forEach((block, index) => {
          const blockWidth = group.widths[index];
          const angle = groupCenter + (-group.width / 2 + consumed + blockWidth / 2) / generationRadius;
          block.forEach((person, personIndex) => {
            const xOffset = block.length === 2
              ? (personIndex === 0 ? -(SPOUSE_GAP + NODE_DIAMETER) / 2 : (SPOUSE_GAP + NODE_DIAMETER) / 2)
              : 0;
            positions.set(person.id, {
              x: Math.cos(angle) * generationRadius + Math.cos(angle + Math.PI / 2) * xOffset,
              y: Math.sin(angle) * generationRadius + Math.sin(angle + Math.PI / 2) * xOffset,
              level: depth,
            });
          });
          consumed += blockWidth + 40;
        });
        angleCursor += groupArc;
      });

      previousGenerationRadius = generationRadius;
    }

    return positions;
  }, [persons]); 

  // Reprend les coordonnées de l'ancien arbre familial : unités de famille
  // côte à côte, générations espacées de 168 px. Le point est le centre
  // de la carte carrée (140 × 140).
  const treePositions = useMemo(() => {
    const positions = new Map<string, { x: number; y: number; level: number }>();
    layout.memberX.forEach((x, id) => {
      const level = layout.levelMap.get(id) ?? 0;
      positions.set(id, { x: x + CARD_WIDTH / 2, y: level * 168 + 70, level });
    });
    return positions;
  }, [layout]);
  const activeLayout = viewMode === 'circular' ? radialLayout : treePositions;

  // --- VUE : centrage, zoom ---
  const moveTo = useCallback((t: Transform, smooth = true) => {
    setAnimate(smooth);
    setTransform(t);
  }, []);

  const bounds = useMemo(() => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    activeLayout.forEach(({ x, y }) => {
      const halfWidth = viewMode === 'tree' ? CARD_WIDTH / 2 : NODE_RADIUS;
      const halfHeight = viewMode === 'tree' ? 70 : NODE_RADIUS;
      minX = Math.min(minX, x - halfWidth);
      maxX = Math.max(maxX, x + halfWidth);
      minY = Math.min(minY, y - halfHeight);
      maxY = Math.max(maxY, y + halfHeight);
    });
    if (!activeLayout.size) return { minX: 0, maxX: 1, minY: 0, maxY: 1 };
    return { minX, maxX, minY, maxY };
  }, [activeLayout, viewMode]);

  const fitAll = useCallback((smooth = true) => {
    const el = containerRef.current;
    if (!el || !el.clientWidth || activeLayout.size === 0) return;
    const { minX, maxX, minY, maxY } = bounds;
    const padding = 24;
    const scale = clampScale(Math.min(
      (el.clientWidth - padding * 2) / (maxX - minX || 1),
      (el.clientHeight - padding * 2) / (maxY - minY || 1),
      0.8,
    ));
    moveTo({
      x: el.clientWidth / 2 - scale * (minX + maxX) / 2,
      y: el.clientHeight / 2 - scale * (minY + maxY) / 2,
      scale,
    }, smooth);
  }, [bounds, activeLayout, moveTo]);

  // Centre une personne dans la partie de l'écran non couverte par le panneau
  const centerOn = useCallback((id: string, panelOpen: boolean, smooth = true) => {
    const el = containerRef.current;
    const point = activeLayout.get(id);
    if (!el || !point) return;
    const mobile = window.innerWidth <= MOBILE_BREAKPOINT;
    const width = el.clientWidth - (panelOpen && !mobile ? PANEL_WIDTH : 0);
    const height = el.clientHeight * (panelOpen && mobile ? 1 - SHEET_RATIO : 1);
    const scale = Math.max(0.8, Math.min(transformRef.current.scale, 1.3));
    moveTo({
      x: width / 2 - scale * point.x,
      y: height / 2 - scale * point.y,
      scale,
    }, smooth);
  }, [activeLayout, moveTo]);

  useEffect(() => {
    const timer = window.setTimeout(() => fitAll(false), 0);
    return () => window.clearTimeout(timer);
  }, [viewMode, fitAll]);

  // L'ancêtre qui a le plus d'enfants sert de point de départ ; ses enfants forment les branches
  const { founder, branches } = useMemo(() => {
    const childrenOf = (id: string) => persons.filter(p => p.mere === id || p.pere === id);
    const top = persons
      .filter(p => !p.mere && !p.pere)
      .sort((a, b) => childrenOf(b.id).length - childrenOf(a.id).length)[0];
    return { founder: top, branches: top ? childrenOf(top.id).filter(c => c.conjoint || childrenOf(c.id).length) : [] };
  }, [persons]);

  // Focus sur les ancêtres au lancement, et à chaque retour sur l'onglet Généalogie
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let visible = false;
    const focusFounder = () => {
      if (!el.clientWidth) { visible = false; return; } // onglet masqué
      if (visible || !founder) return;
      visible = true;
      setSelectedPerson(null);
      setHistory([]);
      setExpanded(false);
      transformRef.current = { ...transformRef.current, scale: 0.8 };
      centerOn(founder.id, false, false);
    };
    focusFounder();
    const observer = new ResizeObserver(focusFounder);
    observer.observe(el);
    return () => observer.disconnect();
  }, [founder, centerOn]);

  const zoomAt = useCallback((factor: number, px: number, py: number, smooth = false) => {
    setAnimate(smooth);
    setTransform(t => {
      const scale = clampScale(t.scale * factor);
      const k = scale / t.scale;
      return { x: px - (px - t.x) * k, y: py - (py - t.y) * k, scale };
    });
  }, []);

  const zoomButton = (factor: number) => {
    const el = containerRef.current;
    if (el) zoomAt(factor, el.clientWidth / 2, el.clientHeight / 2, true);
  };

  // Molette / pincement trackpad : écouteur natif pour pouvoir bloquer le zoom de la page
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // --- SÉLECTION ---
  const requestPersonDeletion = async () => {
    if (!selectedPerson) return;
    if (!window.confirm('Êtes vous sur que cette personne n\'existe pas et que vous souhaitez la supprimer ?')) return;
    try {
      await sendPersonDeletionRequest(selectedPerson.id, getDisplayName(selectedPerson), 'Depuis la fiche de l’arbre');
      window.alert('Votre demande de suppression a été envoyée par e-mail. La fiche reste inchangée pour le moment jusqu’à ce qu’un administrateur vérifie votre demande.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Impossible d’envoyer la demande de suppression.');
    }
  };

  const select = (p: Person, recenter = true) => {
    if (selectedPerson && selectedPerson.id !== p.id) setHistory(h => [...h, selectedPerson]);
    setSelectedPerson(p);
    setExpanded(false);
    if (recenter) centerOn(p.id, true);
  };

  const goBack = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(h => h.slice(0, -1));
    setSelectedPerson(previous);
    centerOn(previous.id, true);
  };

  const closePanel = () => {
    setSelectedPerson(null);
    setHistory([]);
    setExpanded(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closePanel(); setSearch(''); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- GESTES (souris, doigt, stylet) : un seul système pour tous les navigateurs ---
  const localPoint = (e: ReactPointerEvent) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const measure = () => {
    const pts = Array.from(pointers.current.values()).slice(0, 2);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const dist = pts.length === 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    return { cx, cy, dist };
  };

  const handlePointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.isPrimary) pointers.current.clear(); // évite les doigts "fantômes"
    const first = pointers.current.size === 0;
    const tapId = (e.target as Element).closest('[data-pid]')?.getAttribute('data-pid') ?? '';
    pointers.current.set(e.pointerId, localPoint(e));
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      ...measure(),
      start: transformRef.current,
      moved: first ? false : true,
      tapId: first ? tapId : '',
    };
    setAnimate(false);
  };

  const handlePointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, localPoint(e));
    const g = gesture.current;
    const { cx, cy, dist } = measure();
    const tolerance = e.pointerType === 'mouse' ? 3 : 10; // un doigt tremble plus qu'une souris
    if (!g.moved && Math.hypot(cx - g.cx, cy - g.cy) < tolerance) return;
    g.moved = true;
    setIsDragging(true);
    const scale = clampScale(g.dist && dist ? g.start.scale * (dist / g.dist) : g.start.scale);
    const k = scale / g.start.scale;
    const next = { x: cx - (g.cx - g.start.x) * k, y: cy - (g.cy - g.start.y) * k, scale };
    transformRef.current = next;
    setTransform(next);
  };

  const handlePointerEnd = (e: ReactPointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size > 0) {
      gesture.current = { ...measure(), start: transformRef.current, moved: true, tapId: '' };
      return;
    }
    setIsDragging(false);
    if (e.type !== 'pointerup' || gesture.current.moved) return;
    const person = personMap.get(gesture.current.tapId);
    if (person) select(person);
    else closePanel();
  };

  // --- DESSIN DES LIENS (Couples sans enfants + Divorces) ---
  const links = useMemo(() => {
    const paths: React.ReactNode[] = [];
    if (viewMode === 'tree') {
      // Ancien tracé en "râteau" : une descente depuis l'union, un bus
      // horizontal commun à la fratrie, puis une remontée/descente vers
      // chaque enfant. Les coordonnées sont adaptées aux cartes carrées.
      layout.childrenByUnion.forEach((childrenIds, unionKey) => {
        const parents = unionKey.split('::');
        let unionX = 0;
        let unionY = 0;
        let parentLevel = 0;

        if (parents.length === 2) {
          const first = activeLayout.get(parents[0]);
          const second = activeLayout.get(parents[1]);
          if (!first || !second) return;
          parentLevel = first.level;
          unionX = (first.x + second.x) / 2;
          unionY = parentLevel * 168 + 47;
        } else {
          const parent = activeLayout.get(parents[0]);
          if (!parent) return;
          parentLevel = parent.level;
          unionX = parent.x;
          unionY = parentLevel * 168 + 94;
        }

        const parentTop = parentLevel * 168;
        const busY = parentTop + (94 + 168 - PHOTO_RADIUS) / 2;
        const childPoints = childrenIds
          .map(id => activeLayout.get(id))
          .filter((point): point is { x: number; y: number; level: number } => Boolean(point));
        if (!childPoints.length) return;
        const minChildX = Math.min(...childPoints.map(point => point.x));
        const maxChildX = Math.max(...childPoints.map(point => point.x));
        let d = `M ${unionX} ${unionY} V ${busY} M ${Math.min(unionX, minChildX)} ${busY} H ${Math.max(unionX, maxChildX)} `;
        childrenIds.forEach(id => {
          const child = activeLayout.get(id);
          if (!child) return;
          const childTop = child.level * 168;
          d += `M ${child.x} ${busY} V ${childTop - PHOTO_RADIUS} `;
        });
        paths.push(<path key={`rake-${unionKey}`} d={d} className="tree-link" />);
      });
    }
    // Cercles guides : chaque anneau matérialise une génération.
    const rings = new Map<number, number[]>();
    if (viewMode === 'circular') activeLayout.forEach(point => {
      if (point.level === 0) return;
      if (!rings.has(point.level)) rings.set(point.level, []);
      rings.get(point.level)!.push(Math.hypot(point.x, point.y));
    });
    rings.forEach((radii, level) => {
      // Les conjoints sont sur un anneau intérieur : le cercle-guide doit
      // suivre le rayon extérieur de la génération, pas la moyenne des deux.
      const radius = Math.max(...radii);
      paths.push(<circle key={`generation-ring-${level}`} cx="0" cy="0" r={radius} className="tree-generation-ring" />);
    });
    // Traits de couple
    layout.couples.forEach(couple => {
      const a = activeLayout.get(couple.id1);
      const b = activeLayout.get(couple.id2);
      if (!a || !b) return;
      if (viewMode === 'circular') {
        // Les conjoints sont disposés côte à côte sur un anneau : leur liaison
        // suit donc l'arc de cet anneau plutôt qu'une corde horizontale.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 1;
        const startX = a.x + (dx / distance) * NODE_RADIUS;
        const startY = a.y + (dy / distance) * NODE_RADIUS;
        const endX = b.x - (dx / distance) * NODE_RADIUS;
        const endY = b.y - (dy / distance) * NODE_RADIUS;
        const startAngle = Math.atan2(startY, startX);
        const endAngle = Math.atan2(endY, endX);
        let angleDelta = endAngle - startAngle;
        while (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
        while (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
        const sweep = angleDelta >= 0 ? 1 : 0;
        const arcRadius = (Math.hypot(startX, startY) + Math.hypot(endX, endY)) / 2;
        paths.push(
          <path
            key={`couple-${couple.unionKey}`}
            d={`M ${startX} ${startY} A ${arcRadius} ${arcRadius} 0 0 ${sweep} ${endX} ${endY}`}
            className="tree-union-line"
            fill="none"
            strokeDasharray={couple.isDivorced ? '6,6' : 'none'}
          />
        );
      } else {
        const unionY = a.level * 168 + 47;
        paths.push(
          <line
            key={`couple-${couple.unionKey}`}
            x1={Math.min(a.x, b.x) + CARD_WIDTH / 2} y1={unionY}
            x2={Math.max(a.x, b.x) - CARD_WIDTH / 2} y2={unionY}
            className="tree-union-line"
            strokeDasharray={couple.isDivorced ? '6,6' : 'none'}
          />
        );
      }
      if (viewMode === 'tree') {
        const treeUnionY = a.level * 168 + 47;
        paths.push(<circle key={`couple-dot-${couple.unionKey}`} cx={(a.x + b.x) / 2} cy={treeUnionY} r={5} fill={couple.isDivorced ? '#a3827e' : '#7a2035'} />);
      }
    });
    // En mode circulaire, conserver les liaisons directes historiques.
    // En mode arbre, les liaisons orthogonales dessinées plus haut suffisent :
    // ne pas ajouter une seconde liaison depuis le couple vers chaque enfant.
    if (viewMode === 'circular') {
      persons.forEach(child => {
        const parentPoints = [child.mere, child.pere]
          .filter((id): id is string => Boolean(id && personMap.has(id)))
          .map(id => activeLayout.get(id))
          .filter((point): point is { x: number; y: number; level: number } => Boolean(point));
        const childPoint = activeLayout.get(child.id);
        if (!parentPoints.length || !childPoint) return;

        const unionX = parentPoints.reduce((sum, point) => sum + point.x, 0) / parentPoints.length;
        const unionY = parentPoints.reduce((sum, point) => sum + point.y, 0) / parentPoints.length;

        paths.push(
          <line
            key={`parent-child-${child.id}`}
            x1={unionX} y1={unionY} x2={childPoint.x} y2={childPoint.y}
            className="tree-link"
          />
        );
      });
    }
    return paths;
  }, [persons, activeLayout, layout, viewMode, personMap]);

  const nodes = useMemo(() => persons.map(p => {
    const point = activeLayout.get(p.id) || { x: 0, y: 0, level: 0 };
    const sex = p.sexe?.trim().toUpperCase() ?? '';
    const isFemale = sex === 'F';
    const isNonBinary = ['X', 'NB', 'NON BINAIRE', 'NON-BINAIRE'].includes(sex);
    const isOther = ['A', 'AUTRE'].includes(sex);
    const isSelected = selectedPerson?.id === p.id;
    const { displayDate, ageText } = getFormattedDateAndAge(p);
    const name = getDisplayName(p);
    const shortName = truncate(name, `600 11px ${FONT}`);
    const cardFill = isFemale ? '#fcf0f2' : isNonBinary ? '#eeeeee' : isOther ? '#e2e2e2' : '#f0f4f8';
    const stroke = isFemale ? '#d98293' : isNonBinary ? '#929292' : isOther ? '#777777' : '#7b9cb8';
    return (
      <g
        key={p.id}
        data-pid={p.id}
        transform={viewMode === 'tree' ? `translate(${point.x}, ${point.y})` : `translate(${point.x}, ${point.y}) scale(${Math.max(0.9, 1.12 - point.level * 0.035)})`}
        opacity={getOpacity(p.id)}
        className="tree-node circular-tree-node"
        tabIndex={0}
        role="button"
        aria-label={name}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(p); } }}
      >
        <title>{[name, ...(isUnlocked ? [displayDate, ageText] : [])].filter(Boolean).join(' · ')}</title>
        {viewMode === 'tree' ? (
          <>
            <rect x={-CARD_WIDTH / 2} y={-70} width={CARD_WIDTH} height={80} rx={12} fill={cardFill} stroke={isSelected ? '#7a2035' : stroke} strokeWidth={isSelected ? 3.5 : 1.5} />
            <clipPath id={`clip-${p.id}`}><circle cx="0" cy="-70" r={PHOTO_RADIUS} /></clipPath>
            <circle cx="0" cy="-70" r={PHOTO_RADIUS} fill="#e5dacb" />
            <image data-photo-id={p.id} href={getPhotoUrl(p.id)} x={-PHOTO_RADIUS} y={-70 - PHOTO_RADIUS} width={PHOTO_DIAMETER} height={PHOTO_DIAMETER} clipPath={`url(#clip-${p.id})`} preserveAspectRatio="xMidYMid slice" />
            <circle cx="0" cy="-70" r={PHOTO_RADIUS} fill="none" stroke={isSelected ? '#7a2035' : stroke} strokeWidth="1.5" />
            <text x="0" y="-25" textAnchor="middle" className="tree-name circular-tree-name">{shortName}</text>
            {isUnlocked && displayDate && <text x="0" y="-10" textAnchor="middle" className="tree-sub circular-tree-sub">{truncate(displayDate, `10px ${FONT}`)}</text>}
            {isUnlocked && ageText && <text x="0" y="3" textAnchor="middle" className="tree-sub circular-tree-sub">{truncate(ageText, `10px ${FONT}`)}</text>}
          </>
        ) : (
          <>
            <circle r={NODE_RADIUS} fill={cardFill} stroke={isSelected ? '#7a2035' : stroke} strokeWidth={isSelected ? 4 : 2} />
            <clipPath id={`clip-${p.id}`}><circle cx="0" cy="-19" r={PHOTO_RADIUS} /></clipPath>
            <circle cx="0" cy="-19" r={PHOTO_RADIUS} fill="#e5dacb" />
            <image data-photo-id={p.id} href={getPhotoUrl(p.id)} x={-PHOTO_RADIUS} y={-19 - PHOTO_RADIUS} width={PHOTO_DIAMETER} height={PHOTO_DIAMETER} clipPath={`url(#clip-${p.id})`} preserveAspectRatio="xMidYMid slice" />
            <circle cx="0" cy="-19" r={PHOTO_RADIUS} fill="none" stroke={isSelected ? '#7a2035' : stroke} strokeWidth="1.5" />
            <text x="0" y="24" textAnchor="middle" className="tree-name circular-tree-name">{shortName}</text>
            {isUnlocked && displayDate && <text x="0" y="39" textAnchor="middle" className="tree-sub circular-tree-sub">{truncate(displayDate, `10px ${FONT}`)}</text>}
            {isUnlocked && ageText && <text x="0" y="51" textAnchor="middle" className="tree-sub circular-tree-sub">{truncate(ageText, `10px ${FONT}`)}</text>}
          </>
        )}
      </g>
    );
  }), [persons, activeLayout, selectedPerson, closeFamily, isUnlocked, photoVersion]);

  const query = normalize(search.trim());
  const results = query
    ? persons
        .filter(p => query.split(/\s+/).every(w => normalize(isUnlocked ? `${p.prenom} ${p.autresPrenoms} ${getDisplayName(p)}` : p.prenom).includes(w)))
        .slice(0, 8)
    : [];

  const pickResult = (p: Person) => {
    setSearch('');
    (document.activeElement as HTMLElement | null)?.blur(); // ferme le clavier du téléphone
    select(p);
  };

  const relatives = (p: Person) => {
    const known = (ids: string[]) => ids.map(id => personMap.get(id)).filter((x): x is Person => !!x);
    const isSpouseFemale = personMap.get(p.conjoint)?.sexe?.toUpperCase() === 'F';
    return [
      { label: 'Parents', people: known([p.mere, p.pere]) },
      { label: `${isSpouseFemale ? 'Conjointe' : 'Conjoint'}${p.divorced ? ' (divorcés)' : ''}`, people: known([p.conjoint]) },
      { label: 'Frères et sœurs', people: persons.filter(o => o.id !== p.id && ((p.mere && o.mere === p.mere) || (p.pere && o.pere === p.pere))) },
      { label: 'Enfants', people: persons.filter(o => o.mere === p.id || o.pere === p.id) },
    ].filter(g => g.people.length > 0);
  };

  // Charge en priorité les photos de la personne sélectionnée et de son entourage.
  // Le chargement général de l'arbre continue indépendamment en arrière-plan.
  useEffect(() => {
    if (!isUnlocked || !selectedPerson) return;
    const p = selectedPerson;
    const entourageIds = [
      p.id,
      p.mere,
      p.pere,
      p.conjoint,
      ...persons.filter(other => other.id !== p.id && (
        (p.mere && (other.mere === p.mere || other.pere === p.mere)) ||
        (p.pere && (other.mere === p.pere || other.pere === p.pere))
      )).map(other => other.id),
      ...persons.filter(other => other.mere === p.id || other.pere === p.id).map(other => other.id),
    ].filter((id): id is string => Boolean(id));
    const ids = Array.from(new Set(entourageIds)).filter(id =>
      hasFamilyPhoto(id) && !requestedEntouragePhotoIds.current.has(id)
    );
    if (!ids.length) return;
    ids.forEach(id => requestedEntouragePhotoIds.current.add(id));
    void loadFamilyPhotos(ids, setFamilyPhotos).catch(error => {
      ids.forEach(id => requestedEntouragePhotoIds.current.delete(id));
      console.error('Chargement des photos de l’entourage impossible :', error);
    });
  }, [selectedPerson, persons, isUnlocked, photoVersion, handlePhotoBatch]);

  const onPhotoError = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.src = FALLBACK_SILHOUETTE; };

  return (
    <div className="genealogy-app">
      {isUnlocked && photoProgress.total > photoProgress.loaded && (
        <div className="photo-loading-progress" role="status" aria-live="polite">
          <div className="photo-loading-label">Chargement des photos {photoProgress.loaded}/{photoProgress.total}</div>
          <div className="photo-loading-track">
            <div className="photo-loading-fill" style={{ width: `${Math.min(100, (photoProgress.loaded / photoProgress.total) * 100)}%` }} />
          </div>
        </div>
      )}
      <div className="sub-controls">
        <div className="search-box">
          <input
            type="search"
            className="search-input"
            placeholder="Rechercher une personne…"
            aria-label="Rechercher une personne"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) pickResult(results[0]); }}
          />
          {query && (
            <ul className="search-results">
              {results.map(p => (
                <li key={p.id}>
                  <button onClick={() => pickResult(p)}>
                    <span>{getDisplayName(p)}</span>
                    {isUnlocked && <small>{p.dateNaissance}</small>}
                  </button>
                </li>
              ))}
              {results.length === 0 && <li className="no-result">Aucun résultat</li>}
            </ul>
          )}
        </div>
        {branches.length > 0 && (
          <select
            className="select-input"
            aria-label="Aller à une branche"
            value=""
            onChange={(e) => { closePanel(); centerOn(e.target.value, false); }}
          >
            <option value="" disabled>Branches</option>
            {founder && <option value={founder.id}>Les ancêtres</option>}
            {branches.map(b => <option key={b.id} value={b.id}>Branche de {b.prenom}</option>)}
          </select>
        )}
        <span className="badge">{persons.length} personnes</span>
        {isUnlocked && <button
          className="suggest-btn"
          onClick={() => setSuggestionFor(selectedPerson?.id ?? '')}
          aria-label="Information incorrecte ou recommandation"
          title="Information incorrecte ou recommandation"
        >
          ✏️<span className="suggest-text"> Information incorrecte ou recommandation</span>
        </button>}
      </div>

      <div className="genealogy-content">
        <div
          className="network-container"
          ref={containerRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          style={{ cursor: isDragging ? 'grabbing' : 'grab' }}
        >
          <svg width="100%" height="100%">
            <g
              className={animate ? 'tree-canvas smooth' : 'tree-canvas'}
              style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
            >
              {links}
              {nodes}
            </g>
          </svg>
        </div>

        <div className={`zoom-controls ${selectedPerson ? 'panel-open' : ''}`}>
          <div className="view-switch graph-view-switch" role="group" aria-label="Mode d'affichage">
            <button type="button" className={viewMode === 'tree' ? 'active' : ''} onClick={() => changeViewMode('tree')} aria-pressed={viewMode === 'tree'} title="Afficher en arbre" aria-label="Afficher en arbre"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v5M5 8h14M5 8v5m14-5v5M5 13h14M5 13v7m7-7v7m7-7v7" /></svg></button>
            <button type="button" className={viewMode === 'circular' ? 'active' : ''} onClick={() => changeViewMode('circular')} aria-pressed={viewMode === 'circular'} title="Afficher en cercle" aria-label="Afficher en cercle"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="4" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="12" cy="20" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg></button>
          </div>
          <button onClick={() => zoomButton(1.35)} aria-label="Zoomer">+</button>
          <button onClick={() => zoomButton(1 / 1.35)} aria-label="Dézoomer">−</button>
          <button onClick={() => { closePanel(); fitAll(); }} aria-label="Voir tout l'arbre" title="Voir tout l'arbre">⤢</button>
        </div>

        <aside className={`detail-panel ${selectedPerson ? 'open' : ''} ${expanded ? 'expanded' : ''}`}>
          {selectedPerson && (
            <>
              <div className="panel-toolbar">
                <button className="panel-btn" onClick={goBack} disabled={history.length === 0} aria-label="Personne précédente">←</button>
                <button className="panel-btn expand-btn" onClick={() => setExpanded(v => !v)}>
                  {expanded ? 'Réduire ▾' : 'Agrandir ▴'}
                </button>
                <button className="panel-btn" onClick={closePanel} aria-label="Fermer">✕</button>
              </div>
              <div className="detail-panel-inner" key={selectedPerson.id}>
                <div className="detail-head">
                  <div className="detail-photo-wrap">
                    <img className="detail-photo" src={getPhotoUrl(selectedPerson.id)} alt={getDisplayName(selectedPerson)} loading="lazy" decoding="async" onError={onPhotoError} />
                  </div>
                  <div>
                    <h3>{getDisplayName(selectedPerson)}</h3>
                    {isUnlocked && <p className="subtext">{getFormattedDateAndAge(selectedPerson).ageText || 'Âge inconnu'}</p>}
                  </div>
                </div>

                {relatives(selectedPerson).map(group => (
                  <div className="relative-group" key={group.label}>
                    <h4>{group.label}</h4>
                    <div className="relative-chips">
                      {group.people.map(r => (
                        <button key={r.id} className="relative-chip" onClick={() => select(r)}>
                          <img src={getPhotoUrl(r.id)} alt="" loading="lazy" decoding="async" onError={onPhotoError} />
                          {getDisplayName(r)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}

                {isUnlocked && selectedPerson.dateDeces.trim() === "" && isOlderThanOneYear(selectedPerson.dateDerniereModification) && (
                  <div className="stale-record-banner" role="status">
                    ⚠️ Cette fiche n’a pas été mise à jour depuis plus d’un an.
                  </div>
                )}
                {isUnlocked && selectedPerson.dateDeces.trim() === "" && (
                  <div className="last-modified">
                    Dernière modification : {formatLastModified(selectedPerson.dateDerniereModification)}
                  </div>
                )}
                {isUnlocked && <div className="detail-info">
                  {selectedPerson.dateNaissance && (<div className="detail-row"><span className="label">Naissance</span><span className="value">{selectedPerson.jourMoisNaissance ? `${selectedPerson.jourMoisNaissance}/` : ''}{selectedPerson.dateNaissance}</span></div>)}
                  {selectedPerson.dateDeces && (<div className="detail-row"><span className="label">Décès</span><span className="value">{selectedPerson.jourMoisDeces ? `${selectedPerson.jourMoisDeces}/` : ''}{selectedPerson.dateDeces}</span></div>)}
                  {selectedPerson.sexe && (<div className="detail-row"><span className="label">Sexe</span><span className="value">{(() => {
                    const sex = selectedPerson.sexe.trim().toUpperCase();
                    if (sex === 'F') return 'Femme';
                    if (['H', 'M'].includes(sex)) return 'Homme';
                    if (['X', 'NB', 'NON BINAIRE', 'NON-BINAIRE'].includes(sex)) return 'Non binaire';
                    if (['A', 'AUTRE'].includes(sex)) return 'Autre';
                    return selectedPerson.sexe;
                  })()}</span></div>)}
                  {selectedPerson.autresPrenoms && (<div className="detail-row"><span className="label">Autres prénoms</span><span className="value">{selectedPerson.autresPrenoms}</span></div>)}
                  {selectedPerson.email && (<div className="detail-row"><span className="label">E-mail</span><span className="value"><a href={`mailto:${selectedPerson.email}`}>{selectedPerson.email}</a></span></div>)}
                  {selectedPerson.telephone && (<div className="detail-row"><span className="label">Téléphone</span><span className="value"><a href={`tel:${selectedPerson.telephone.replace(/[^\d+]/g, '')}`}>{selectedPerson.telephone}</a></span></div>)}
                  {selectedPerson.poste && (<div className="detail-row"><span className="label">Poste</span><span className="value">{selectedPerson.poste}</span></div>)}
                  {selectedPerson.entreprise && (<div className="detail-row"><span className="label">Entreprise</span><span className="value">{selectedPerson.entreprise}</span></div>)}
                  {selectedPerson.maison && (<div className="detail-row"><span className="label">Maison</span><span className="value">{selectedPerson.maison}</span></div>)}
                </div>}

                {isUnlocked && <button className="suggest-btn" onClick={() => setSuggestionFor(selectedPerson.id)}>
                  ✏️ Information incorrecte ou recommandation
                </button>}
                {isUnlocked && <button className="person-delete-btn" onClick={requestPersonDeletion}>
                  Supprimer
                </button>}
              </div>
            </>
          )}
        </aside>
      </div>

      {isUnlocked && suggestionFor !== null && (
        <SuggestionForm persons={persons} initialId={suggestionFor} initialMode={suggestionMode} onClose={() => setSuggestionFor(null)} onDataUpdated={onDataUpdated} />
      )}
    </div>
  );
}