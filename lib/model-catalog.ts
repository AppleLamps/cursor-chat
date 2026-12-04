import { createHash } from "node:crypto";
import { Cursor } from "@cursor/sdk";
import type {
  ModelListItem,
  ModelParameterDefinition,
  ModelParameterValue,
  ModelSelection,
  ModelVariant
} from "@cursor/sdk";
import { AVAILABLE_MODELS, DEFAULT_MODEL_ID } from "@/lib/defaults";

export type CatalogModel = {
  id: string;
  displayName: string;
  description?: string;
  aliases: string[];
  parameters: ModelParameterDefinition[];
  variants: ModelVariant[];
  model: ModelSelection;
};

export type ModelCatalog = {
  models: CatalogModel[];
  fallback: boolean;
};

const CACHE_TTL_MS = 60_000;
/** A failed lookup is remembered briefly so a bad key cannot hammer Cursor. */
const FAILURE_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 100;
type CacheEntry =
  | { expiresAt: number; value: ModelCatalog }
  | { expiresAt: number; error: unknown };
const catalogCache = new Map<string, CacheEntry>();

function normalizeParams(value: unknown): ModelParameterValue[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const params = value
    .filter(
      (item): item is ModelParameterValue =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as ModelParameterValue).id === "string" &&
        typeof (item as ModelParameterValue).value === "string"
    )
    .map((item) => ({ id: item.id.trim(), value: item.value.trim() }))
    .filter((item) => item.id && item.value);

  return params.length > 0 ? params : undefined;
}

function parameterValueLabel(
  param: ModelParameterValue,
  parameters: ModelParameterDefinition[],
  includeParameterName: boolean
) {
  const definition = parameters.find((candidate) => candidate.id === param.id);
  const value = definition?.values.find(
    (candidate) => candidate.value === param.value
  );
  const valueLabel = value?.displayName?.trim() || param.value;
  if (!includeParameterName) return valueLabel;
  return `${definition?.displayName?.trim() || param.id}: ${valueLabel}`;
}

function normalizeVariants(
  item: ModelListItem,
  modelDisplayName: string,
  parameters: ModelParameterDefinition[]
): ModelVariant[] {
  if (!Array.isArray(item.variants)) return [];

  const selectionIndexes = new Map<string, number>();
  const normalized: ModelVariant[] = [];
  for (const variant of item.variants) {
    const params = normalizeParams(variant.params);
    if (!params?.length) continue;

    const selectionKey = modelSelectionKey({ id: item.id, params });
    const existingIndex = selectionIndexes.get(selectionKey);
    if (existingIndex !== undefined) {
      const existing = normalized[existingIndex];
      if (variant.isDefault) existing.isDefault = true;
      const existingMax = existing.isMaxMode === true;
      const incomingMax = variant.isMaxMode === true;
      if (existingMax !== incomingMax) {
        delete existing.isMaxMode;
      } else if (incomingMax) {
        existing.isMaxMode = true;
      }
      continue;
    }
    selectionIndexes.set(selectionKey, normalized.length);

    normalized.push({
      params,
      displayName: variant.displayName?.trim() || "",
      ...(variant.description?.trim()
        ? { description: variant.description.trim() }
        : {}),
      ...(variant.isDefault ? { isDefault: true } : {}),
      ...(variant.isMaxMode ? { isMaxMode: true } : {})
    });
  }
  const labelCounts = new Map<string, number>();
  for (const variant of normalized) {
    const key = variant.displayName.toLocaleLowerCase();
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }

  return normalized.map((variant) => {
    const rawLabel = variant.displayName;
    const labelIsModelName =
      rawLabel.localeCompare(modelDisplayName, undefined, {
        sensitivity: "accent"
      }) === 0;
    const labelIsRepeated =
      (labelCounts.get(rawLabel.toLocaleLowerCase()) ?? 0) > 1;
    const derivedLabel = variant.params
      .map((param) =>
        parameterValueLabel(param, parameters, variant.params.length > 1)
      )
      .join(" · ");
    const displayName =
      !rawLabel || labelIsModelName || labelIsRepeated ? derivedLabel : rawLabel;

    const maxLabel =
      variant.isMaxMode && !/max/i.test(displayName) ? " · Max" : "";
    return {
      ...variant,
      displayName: `${displayName}${maxLabel}${variant.isDefault ? " (default)" : ""}`
    };
  });
}

function normalizeCatalogModel(item: ModelListItem): CatalogModel | null {
  const id = item.id?.trim();
  if (!id) return null;
  const displayName = item.displayName?.trim() || id;

  const parameters = Array.isArray(item.parameters)
    ? item.parameters
        .filter(
          (parameter) =>
            Boolean(parameter?.id?.trim()) &&
            Array.isArray(parameter.values) &&
            parameter.values.length > 0
        )
        .map((parameter) => ({
          id: parameter.id.trim(),
          ...(parameter.displayName?.trim()
            ? { displayName: parameter.displayName.trim() }
            : {}),
          values: parameter.values
            .filter((value) => Boolean(value?.value?.trim()))
            .map((value) => ({
              value: value.value.trim(),
              ...(value.displayName?.trim()
                ? { displayName: value.displayName.trim() }
                : {})
            }))
        }))
        .filter((parameter) => parameter.values.length > 0)
    : [];
  const variants = normalizeVariants(item, displayName, parameters);
  const defaultVariant = variants.find((variant) => variant.isDefault);
  const defaultParams = defaultVariant?.params;

  return {
    id,
    displayName,
    ...(item.description?.trim()
      ? { description: item.description.trim() }
      : {}),
    aliases: Array.isArray(item.aliases)
      ? [...new Set(item.aliases.map((alias) => alias.trim()).filter(Boolean))]
      : [],
    parameters,
    variants,
    model: {
      id,
      ...(defaultParams?.length ? { params: defaultParams } : {}),
      ...(defaultVariant?.isMaxMode ? { maxMode: true } : {})
    }
  };
}

function fallbackCatalog(): ModelCatalog {
  return {
    fallback: true,
    models: AVAILABLE_MODELS.map((model) => ({
      id: model.id,
      displayName: model.label,
      description: model.description,
      aliases: [],
      parameters: [],
      variants: [],
      model: { id: model.id }
    }))
  };
}

function cacheKey(apiKey: string) {
  return createHash("sha256").update(apiKey.trim()).digest("base64url");
}

function putCache(key: string, entry: Omit<CacheEntry, "expiresAt">, ttlMs: number) {
  const now = Date.now();
  for (const [candidate, entry] of catalogCache) {
    if (entry.expiresAt <= now) catalogCache.delete(candidate);
  }
  while (catalogCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = catalogCache.keys().next().value;
    if (!oldest) break;
    catalogCache.delete(oldest);
  }
  catalogCache.set(key, { ...entry, expiresAt: now + ttlMs } as CacheEntry);
}

export async function getModelCatalog(apiKey: string): Promise<ModelCatalog> {
  const key = cacheKey(apiKey);
  const cached = catalogCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    if ("error" in cached) throw cached.error;
    return cached.value;
  }
  if (cached) catalogCache.delete(key);

  let list;
  try {
    list = await Cursor.models.list({ apiKey });
  } catch (error) {
    putCache(key, { error }, FAILURE_TTL_MS);
    throw error;
  }

  const models = list
    .map(normalizeCatalogModel)
    .filter((model): model is CatalogModel => model !== null);
  const value = models.length > 0 ? { models, fallback: false } : fallbackCatalog();
  putCache(key, { value }, CACHE_TTL_MS);
  return value;
}

/** True when Cursor rejected the API key (401/403) rather than failing to answer. */
export function isAuthFailure(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  return status === 401 || status === 403;
}

export function getFallbackModelCatalog() {
  return fallbackCatalog();
}

export function normalizeModelSelection(
  value: unknown,
  legacyModelId?: unknown
): ModelSelection | null {
  if (value !== undefined) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const id = (value as ModelSelection).id;
    if (typeof id !== "string" || !id.trim()) return null;
    const rawParams = (value as ModelSelection).params;
    const params = normalizeParams(rawParams);
    if (
      rawParams !== undefined &&
      (!Array.isArray(rawParams) ||
        (rawParams.length > 0 && params?.length !== rawParams.length))
    ) {
      return null;
    }
    return { id: id.trim(), ...(params ? { params } : {}) };
  }

  const id =
    typeof legacyModelId === "string" && legacyModelId.trim()
      ? legacyModelId.trim()
      : DEFAULT_MODEL_ID;
  return { id };
}

export function validateSelectionAgainstCatalog(
  selection: ModelSelection,
  catalog: ModelCatalog
): { ok: true; value: ModelSelection } | { ok: false; error: string } {
  const matches = catalog.models.filter(
    (model) => model.id === selection.id || model.aliases.includes(selection.id)
  );
  if (matches.length > 1) {
    return { ok: false, error: "The selected Cursor model alias is ambiguous." };
  }
  const item = matches[0];
  if (!item) {
    return { ok: false, error: "The selected Cursor model is not available." };
  }

  const id = item.id;
  const params = selection.params ?? item.model.params;
  if (!params?.length) {
    return {
      ok: true,
      value: item.model.maxMode ? { id, maxMode: true } : { id }
    };
  }

  const seen = new Set<string>();
  for (const param of params) {
    if (seen.has(param.id)) {
      return { ok: false, error: `Duplicate model parameter: ${param.id}.` };
    }
    seen.add(param.id);
    const definition = item.parameters.find((candidate) => candidate.id === param.id);
    if (
      !definition ||
      !definition.values.some((candidate) => candidate.value === param.value)
    ) {
      return {
        ok: false,
        error: `Unsupported value for model parameter ${param.id}.`
      };
    }
  }

  const canonicalParams = [...params].sort((a, b) => a.id.localeCompare(b.id));
  return {
    ok: true,
    value: {
      id,
      params: canonicalParams,
      ...(variantRequiresMaxMode(item, canonicalParams) ? { maxMode: true } : {})
    }
  };
}

function sameParamSet(
  left: ModelParameterValue[] | undefined,
  right: ModelParameterValue[]
) {
  const normalized = [...(left ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (normalized.length !== right.length) return false;
  return normalized.every(
    (param, index) =>
      param.id === right[index]?.id && param.value === right[index]?.value
  );
}

/** Max mode is required when every catalog variant for these params says so. */
function variantRequiresMaxMode(
  item: CatalogModel,
  params: ModelParameterValue[]
) {
  const matching = item.variants.filter((variant) =>
    sameParamSet(variant.params, params)
  );
  return matching.length > 0 && matching.every((variant) => variant.isMaxMode === true);
}

export function modelSelectionKey(selection: ModelSelection) {
  const params = [...(selection.params ?? [])].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  return JSON.stringify({
    id: selection.id,
    ...(params.length ? { params } : {}),
    ...(selection.maxMode ? { maxMode: true } : {})
  });
}

export function clearModelCatalogCacheForTests() {
  catalogCache.clear();
}
