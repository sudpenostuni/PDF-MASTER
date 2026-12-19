import { v4 as uuidv4 } from 'uuid';
import {
  BUILT_IN_REGISTER_PROFILES,
  type RegisterProfile,
} from './register-types';

const STORAGE_KEY = 'gestione_registri_profiles_v1';
const ACTIVE_PROFILE_KEY = 'gestione_registri_active_profile_v1';

function cloneProfile(p: RegisterProfile): RegisterProfile {
  return {
    ...p,
    leftTrim: { ...p.leftTrim },
    rightTrim: { ...p.rightTrim },
    deskewOptions: { ...p.deskewOptions },
    shadowOptions: { ...p.shadowOptions },
  };
}

export function loadRegisterProfiles(): RegisterProfile[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return BUILT_IN_REGISTER_PROFILES.map(cloneProfile);
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return BUILT_IN_REGISTER_PROFILES.map(cloneProfile);
    }
    // Ensure every profile has valid nested structures by merging with baseline defaults
    const baseline = BUILT_IN_REGISTER_PROFILES[0];
    return parsed.map((item: Partial<RegisterProfile>) => {
      // If this is an untouched v1 built-in profile, seamlessly adopt v2 defaults
      // (single_alternating default + geometric auto-deskew enabled)
      const builtInMatch =
        item.isBuiltIn &&
        item.updatedAt === '2026-01-01T00:00:00.000Z'
          ? BUILT_IN_REGISTER_PROFILES.find((b) => b.id === item.id)
          : undefined;
      if (builtInMatch) {
        return cloneProfile(builtInMatch);
      }

      return {
        ...cloneProfile(baseline),
        ...item,
        id: typeof item.id === 'string' && item.id ? item.id : uuidv4(),
        name:
          typeof item.name === 'string' && item.name.trim()
            ? item.name
            : 'Profilo Registro',
        notes: typeof item.notes === 'string' ? item.notes : '',
        updatedAt:
          typeof item.updatedAt === 'string'
            ? item.updatedAt
            : new Date().toISOString(),
        leftTrim: { ...baseline.leftTrim, ...(item.leftTrim ?? {}) },
        rightTrim: { ...baseline.rightTrim, ...(item.rightTrim ?? {}) },
        deskewOptions: { ...baseline.deskewOptions, ...(item.deskewOptions ?? {}) },
        shadowOptions: { ...baseline.shadowOptions, ...(item.shadowOptions ?? {}) },
      };
    });
  } catch {
    return BUILT_IN_REGISTER_PROFILES.map(cloneProfile);
  }
}

export function saveRegisterProfiles(profiles: RegisterProfile[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
  } catch (err) {
    console.warn('Impossibile salvare i profili registro in localStorage:', err);
  }
}

export function loadActiveProfileId(profiles: RegisterProfile[]): string {
  try {
    const saved = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    if (saved && profiles.some((p) => p.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return profiles[0]?.id ?? BUILT_IN_REGISTER_PROFILES[0].id;
}

export function saveActiveProfileId(profileId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
  } catch {
    // ignore
  }
}

export function createNewRegisterProfile(
  base: RegisterProfile,
  name: string,
  notes = ''
): RegisterProfile {
  return {
    ...cloneProfile(base),
    id: uuidv4(),
    name: name.trim() || 'Nuovo Profilo Registro',
    notes: notes.trim(),
    isBuiltIn: false,
    updatedAt: new Date().toISOString(),
  };
}

export function exportProfilesToJson(profiles: RegisterProfile[]): string {
  return JSON.stringify(
    {
      format: 'gestione-registri-profiles',
      version: 2,
      exportedAt: new Date().toISOString(),
      profiles,
    },
    null,
    2
  );
}

export function parseImportedProfilesJson(jsonText: string): RegisterProfile[] {
  const parsed = JSON.parse(jsonText);
  const rawList: unknown = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as any).profiles)
    ? (parsed as any).profiles
    : null;

  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new Error('Il file JSON non contiene profili registro validi.');
  }

  const baseline = BUILT_IN_REGISTER_PROFILES[0];
  return rawList.map((item: any) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Formato profilo non valido nel file JSON.');
    }
    return {
      ...cloneProfile(baseline),
      ...item,
      id: uuidv4(),
      isBuiltIn: false,
      name:
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : 'Profilo Importato',
      notes: typeof item.notes === 'string' ? item.notes : '',
      updatedAt: new Date().toISOString(),
      leftTrim: { ...baseline.leftTrim, ...(item.leftTrim ?? {}) },
      rightTrim: { ...baseline.rightTrim, ...(item.rightTrim ?? {}) },
      deskewOptions: { ...baseline.deskewOptions, ...(item.deskewOptions ?? {}) },
      shadowOptions: { ...baseline.shadowOptions, ...(item.shadowOptions ?? {}) },
    };
  });
}
