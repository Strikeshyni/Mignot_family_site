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
import { hasFamilyPhoto, loadFamilyPhotos } from '../utils/genealogyApi';
import '../styles/GenealogyPage.css';
import SuggestionForm from '../components/SuggestionForm';

interface Props {
  persons: Person[];
  isUnlocked: boolean;
}

const FOCUS_DIMMED_OPACITY = 0.4;
const CARD_WIDTH = 140;
const CARD_HEIGHT = 94;
const PHOTO_DIAMETER = 46;
const PHOTO_RADIUS = PHOTO_DIAMETER / 2; // la photo dépasse d'autant au-dessus de la bulle
const SPOUSE_GAP = 36; // espace entre les deux bulles d'un couple
const UNIT_GAP = 36; // espace entre deux familles voisines
const LEVEL_HEIGHT = 168;
const TEXT_WIDTH = CARD_WIDTH - 14;
const MIN_SCALE = 0.015;
const MAX_SCALE = 3;
const MOBILE_BREAKPOINT = 800; // même valeur que dans GenealogyPage.css
const PANEL_WIDTH = 360;
const SHEET_RATIO = 0.48; // hauteur du panneau replié sur mobile (voir CSS)

type Transform = { x: number; y: number; scale: number };

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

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

// Répartit le nom sur une ou deux lignes ; "née …" passe de préférence à la ligne
function wrapName(name: string, font: string): string[] {
  const fits = (t: string) => truncate(t, font) === t;
  if (fits(name)) return [name];
  const nee = name.indexOf(' née ');
  if (nee > 0) return [truncate(name.slice(0, nee), font), truncate(name.slice(nee + 1), font)];
  const words = name.split(' ');
  let i = 1;
  while (i < words.length - 1 && fits(words.slice(0, i + 1).join(' '))) i++;
  return [words.slice(0, i).join(' '), words.slice(i).join(' ')]
    .filter(Boolean)
    .map(line => truncate(line, font));
}

export default function GenealogyPage({ persons, isUnlocked }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [selectedPerson, setSelectedPerson] = useState<Person | null>(null);
  const [history, setHistory] = useState<Person[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  // null : formulaire fermé ; '' : ouvert sans personne ; sinon l'ID présélectionné
  const [suggestionFor, setSuggestionFor] = useState<string | null>(null);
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
    while (queue.length > 0) {
      const { u, lvl } = queue.shift()!;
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

  // --- VUE : centrage, zoom ---
  const moveTo = useCallback((t: Transform, smooth = true) => {
    setAnimate(smooth);
    setTransform(t);
  }, []);

  const bounds = useMemo(() => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    layout.memberX.forEach((x, id) => {
      const y = (layout.levelMap.get(id) ?? 0) * LEVEL_HEIGHT;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + CARD_WIDTH);
      minY = Math.min(minY, y - PHOTO_RADIUS);
      maxY = Math.max(maxY, y + CARD_HEIGHT);
    });
    return { minX, maxX, minY, maxY };
  }, [layout]);

  const fitAll = useCallback((smooth = true) => {
    const el = containerRef.current;
    if (!el || !el.clientWidth || layout.memberX.size === 0) return;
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
  }, [bounds, layout, moveTo]);

  // Centre une personne dans la partie de l'écran non couverte par le panneau
  const centerOn = useCallback((id: string, panelOpen: boolean, smooth = true) => {
    const el = containerRef.current;
    const x = layout.memberX.get(id);
    if (!el || x === undefined) return;
    const mobile = window.innerWidth <= MOBILE_BREAKPOINT;
    const width = el.clientWidth - (panelOpen && !mobile ? PANEL_WIDTH : 0);
    const height = el.clientHeight * (panelOpen && mobile ? 1 - SHEET_RATIO : 1);
    const y = (layout.levelMap.get(id) ?? 0) * LEVEL_HEIGHT;
    const scale = Math.max(0.8, Math.min(transformRef.current.scale, 1.3));
    moveTo({
      x: width / 2 - scale * (x + CARD_WIDTH / 2),
      y: height / 2 - scale * (y + (CARD_HEIGHT - PHOTO_RADIUS) / 2),
      scale,
    }, smooth);
  }, [layout, moveTo]);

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
    
    // 1. Dessiner TOUTES les lignes de couples (même sans enfants)
    layout.couples.forEach(couple => {
      const { id1, id2, isDivorced, unionKey } = couple;
      const p1X = layout.memberX.get(id1);
      const p2X = layout.memberX.get(id2);
      const p1Lvl = layout.levelMap.get(id1) || 0;

      if (p1X !== undefined && p2X !== undefined) {
        const leftX = Math.min(p1X, p2X);
        const rightX = Math.max(p1X, p2X);
        const minX = leftX + CARD_WIDTH;
        const maxX = rightX;
        const unionY = p1Lvl * LEVEL_HEIGHT + CARD_HEIGHT / 2;
        const unionX = (minX + maxX) / 2;

        paths.push(
          <line 
            key={`couple-${unionKey}`} 
            x1={minX} y1={unionY} x2={maxX} y2={unionY} 
            className="tree-union-line" 
            strokeDasharray={isDivorced ? "6,6" : "none"} // Pointillé si divorcé
          />
        );
        paths.push(<circle key={`dot-${unionKey}`} cx={unionX} cy={unionY} r={5} fill={isDivorced ? "#a3827e" : "#7a2035"} />);
      }
    });

    // 2. Dessiner les lignes vers les enfants
    layout.childrenByUnion.forEach((childrenIds, unionKey) => {
      const parents = unionKey.split('::');
      let unionX = 0, unionY = 0;

      if (parents.length === 2) {
        const p1X = layout.memberX.get(parents[0]);
        const p2X = layout.memberX.get(parents[1]);
        const p1Lvl = layout.levelMap.get(parents[0]) || 0;
        if (p1X === undefined || p2X === undefined) return;
        const leftX = Math.min(p1X, p2X);
        const rightX = Math.max(p1X, p2X);
        unionY = p1Lvl * LEVEL_HEIGHT + CARD_HEIGHT / 2;
        unionX = (leftX + CARD_WIDTH + rightX) / 2;
      } else {
        const p1X = layout.memberX.get(parents[0]);
        const p1Lvl = layout.levelMap.get(parents[0]) || 0;
        if (p1X === undefined) return;
        unionX = p1X + CARD_WIDTH / 2;
        unionY = p1Lvl * LEVEL_HEIGHT + CARD_HEIGHT;
      }

      // Le trait horizontal passe entre le bas des bulles parentes et le haut des photos des enfants
      const parentTop = (layout.levelMap.get(parents[0]) || 0) * LEVEL_HEIGHT;
      const busY = parentTop + (CARD_HEIGHT + LEVEL_HEIGHT - PHOTO_RADIUS) / 2;
      const childCoords = childrenIds.map(id => (layout.memberX.get(id) ?? 0) + CARD_WIDTH / 2);
      const minChildX = Math.min(...childCoords);
      const maxChildX = Math.max(...childCoords);

      let d = `M ${unionX} ${unionY} V ${busY} `;
      // Toujours relié au point d'union, même avec un enfant unique décalé
      d += `M ${Math.min(unionX, minChildX)} ${busY} H ${Math.max(unionX, maxChildX)} `;
      childrenIds.forEach(id => {
        const cx = (layout.memberX.get(id) ?? 0) + CARD_WIDTH / 2;
        const cy = (layout.levelMap.get(id) ?? 0) * LEVEL_HEIGHT;
        d += `M ${cx} ${busY} V ${cy - PHOTO_RADIUS} `;
      });

      paths.push(<path key={`rake-${unionKey}`} d={d} className="tree-link" />);
    });

    return paths;
  }, [layout]);

  const nodes = useMemo(() => persons.map(p => {
    const x = layout.memberX.get(p.id) ?? 0;
    const y = (layout.levelMap.get(p.id) ?? 0) * LEVEL_HEIGHT;
    const isFemale = p.sexe?.toUpperCase() === 'F';
    const isSelected = selectedPerson?.id === p.id;
    const { displayDate, ageText } = getFormattedDateAndAge(p);
    const name = getDisplayName(p);
    const lines = [
      ...wrapName(name, `600 13px ${FONT}`).map(text => ({ text, className: 'tree-name', height: 16 })),
      ...(isUnlocked ? [displayDate, ageText].filter(Boolean).map(text => ({ text: truncate(text, `11px ${FONT}`), className: 'tree-sub', height: 14 })) : []),
    ];
    // Bloc de texte centré dans l'espace libre sous la photo
    let lineY = (CARD_HEIGHT + PHOTO_RADIUS - lines.reduce((sum, l) => sum + l.height, 0)) / 2;
    const stroke = isFemale ? '#d98293' : '#7b9cb8';

    return (
      <g
        key={p.id}
        data-pid={p.id}
        transform={`translate(${x}, ${y})`}
        opacity={getOpacity(p.id)}
        className="tree-node"
        tabIndex={0}
        role="button"
        aria-label={name}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(p); } }}
      >
        <title>{[name, ...(isUnlocked ? [displayDate, ageText] : [])].filter(Boolean).join(' · ')}</title>
        <rect width={CARD_WIDTH} height={CARD_HEIGHT} rx={12} fill={isFemale ? '#fcf0f2' : '#f0f4f8'} stroke={isSelected ? '#7a2035' : stroke} strokeWidth={isSelected ? 3.5 : 1.5} />
        <clipPath id={`clip-${p.id}`}><circle cx={CARD_WIDTH / 2} cy={0} r={PHOTO_RADIUS} /></clipPath>
        <circle cx={CARD_WIDTH / 2} cy={0} r={PHOTO_RADIUS} fill="#e5dacb" />
        <image data-photo-id={p.id} href={getPhotoUrl(p.id)} x={CARD_WIDTH / 2 - PHOTO_RADIUS} y={-PHOTO_RADIUS} width={PHOTO_DIAMETER} height={PHOTO_DIAMETER} clipPath={`url(#clip-${p.id})`} preserveAspectRatio="xMidYMid slice" />
        <circle cx={CARD_WIDTH / 2} cy={0} r={PHOTO_RADIUS} fill="none" stroke={isSelected ? '#7a2035' : stroke} strokeWidth={2} />
        {/* Texte SVG : foreignObject est mal placé sur certains navigateurs (Safari iPhone) */}
        {lines.map((line, i) => {
          const baseline = lineY + line.height * 0.75;
          lineY += line.height;
          return <text key={i} x={CARD_WIDTH / 2} y={baseline} textAnchor="middle" className={line.className}>{line.text}</text>;
        })}
      </g>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [persons, layout, selectedPerson, closeFamily, isUnlocked, photoVersion]);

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

                {isUnlocked && <div className="detail-info">
                  {selectedPerson.autresPrenoms && (<div className="detail-row"><span className="label">Autres prénoms</span><span className="value">{selectedPerson.autresPrenoms}</span></div>)}
                  {selectedPerson.maison && (<div className="detail-row"><span className="label">Maison</span><span className="value">{selectedPerson.maison}</span></div>)}
                  {selectedPerson.sexe && (<div className="detail-row"><span className="label">Sexe</span><span className="value">{selectedPerson.sexe.toUpperCase() === 'F' ? 'Femme' : 'Homme'}</span></div>)}
                  {selectedPerson.dateNaissance && (<div className="detail-row"><span className="label">Naissance</span><span className="value">{selectedPerson.jourMoisNaissance ? `${selectedPerson.jourMoisNaissance}/` : ''}{selectedPerson.dateNaissance}</span></div>)}
                  {selectedPerson.dateDeces && (<div className="detail-row"><span className="label">Décès</span><span className="value">{selectedPerson.jourMoisDeces ? `${selectedPerson.jourMoisDeces}/` : ''}{selectedPerson.dateDeces}</span></div>)}
                </div>}

                {isUnlocked && <button className="suggest-btn" onClick={() => setSuggestionFor(selectedPerson.id)}>
                  ✏️ Information incorrecte ou recommandation
                </button>}
              </div>
            </>
          )}
        </aside>
      </div>

      {isUnlocked && suggestionFor !== null && (
        <SuggestionForm persons={persons} initialId={suggestionFor} onClose={() => setSuggestionFor(null)} />
      )}
    </div>
  );
}