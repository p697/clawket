import { isJson, type Json } from '../store/files';

/* What a Gateway answers has no type here: each field is read as what it should be, or as missing. */

export const json = (value: unknown): Json => (isJson(value) ? value : {});
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
export const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
