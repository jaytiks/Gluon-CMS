/**
 * Built-in field validators. Pure functions with no server dependencies, so the admin panel can
 * run exactly the same checks in the browser for instant feedback.
 *
 * Each returns `true` or an error message.
 */

import { checkRichText, DEFAULT_FEATURES } from '../richtext/schema.js';

const REQUIRED = 'This field is required.';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @param {unknown} v */
const empty = (v) => v === null || v === undefined || v === '';

/**
 * @param {any} field  sanitized field config
 * @param {unknown} value
 * @param {{ required?: boolean }} [options]  required defaults to field.required
 * @returns {true | string}
 */
export function validateValue(field, value, options = {}) {
  const required = options.required ?? Boolean(field.required);
  const fn = validators[field.type];
  if (!fn) return true;
  return fn(field, value, required);
}

/** @type {Record<string, (field: any, value: any, required: boolean) => true | string>} */
export const validators = {
  text: textLike,
  textarea: textLike,

  email(field, value, required) {
    if (empty(value)) return required ? REQUIRED : true;
    if (typeof value !== 'string') return 'Must be text.';
    // The length first: the pattern takes far too long on a very long value.
    if (value.length > 254) return 'Email addresses can be at most 254 characters.';
    if (!EMAIL_RE.test(value)) return 'Enter a valid email address.';
    return true;
  },

  number(field, value, required) {
    if (empty(value)) return required ? REQUIRED : true;
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'Must be a number.';
    if (field.integer && !Number.isInteger(value)) return 'Must be a whole number.';
    if (field.min !== undefined && value < field.min) return `Must be at least ${field.min}.`;
    if (field.max !== undefined && value > field.max) return `Must be at most ${field.max}.`;
    return true;
  },

  checkbox(field, value, required) {
    if (value === null || value === undefined) return required ? REQUIRED : true;
    if (typeof value !== 'boolean') return 'Must be true or false.';
    return true;
  },

  select(field, value, required) {
    const allowed = field.options.map((o) => o.value);
    if (field.hasMany) {
      if (value === null || value === undefined) return required ? REQUIRED : true;
      if (!Array.isArray(value)) return 'Must be a list of options.';
      if (required && value.length === 0) return REQUIRED;
      const bad = value.find((v) => !allowed.includes(v));
      if (bad !== undefined) return `"${bad}" is not one of the options.`;
      if (new Set(value).size !== value.length) return 'Each option can be chosen only once.';
      return rows(field, value.length);
    }
    if (empty(value)) return required ? REQUIRED : true;
    if (!allowed.includes(value)) return `"${value}" is not one of the options.`;
    return true;
  },

  date(field, value, required) {
    if (empty(value)) return required ? REQUIRED : true;
    if (!(value instanceof Date) && typeof value !== 'string') return 'Must be a date.';
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return 'Must be a valid date.';
    return true;
  },

  richText(field, value, required) {
    if (value === null || value === undefined) return required ? REQUIRED : true;
    if (typeof value !== 'object' || Array.isArray(value) || value.type !== 'doc') {
      return 'Must be a rich text document.';
    }
    if (required && !(Array.isArray(value.content) && value.content.some(hasText))) return REQUIRED;
    return checkRichText(value, field.features ?? DEFAULT_FEATURES);
  },

  relationship: relationship,
  upload: relationship,

  array(field, value, required) {
    if (value === null || value === undefined) return required ? REQUIRED : true;
    if (!Array.isArray(value)) return 'Must be a list.';
    if (value.some((row) => row === null || typeof row !== 'object' || Array.isArray(row))) return 'Each row must be an object.';
    if (required && value.length === 0) return REQUIRED;
    return rows(field, value.length);
  },

  blocks(field, value, required) {
    if (value === null || value === undefined) return required ? REQUIRED : true;
    if (!Array.isArray(value)) return 'Must be a list of blocks.';
    if (required && value.length === 0) return REQUIRED;
    for (const row of value) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) return 'Each block must be an object.';
      if (!field.blocks.some((b) => b.slug === row.blockType)) {
        return `"${row.blockType}" is not an allowed block type.`;
      }
    }
    return rows(field, value.length);
  },

  group(field, value, required) {
    if (value === null || value === undefined) return true;
    if (typeof value !== 'object' || Array.isArray(value)) return 'Must be an object.';
    return true;
  }
};

function textLike(field, value, required) {
  if (empty(value)) return required ? REQUIRED : true;
  if (typeof value !== 'string') return 'Must be text.';
  if (required && value.trim() === '') return REQUIRED;
  if (field.minLength !== undefined && value.length < field.minLength) {
    return `Must be at least ${field.minLength} characters.`;
  }
  if (field.maxLength !== undefined && value.length > field.maxLength) {
    return `Must be at most ${field.maxLength} characters.`;
  }
  return true;
}

function relationship(field, value, required) {
  const targets = [field.relationTo].flat();
  const check = (item) => {
    if (field.polymorphic) {
      if (!item || typeof item !== 'object' || !targets.includes(item.relationTo)) {
        return `Must be { relationTo, value } with relationTo one of: ${targets.join(', ')}.`;
      }
      const v = item.value && typeof item.value === 'object' ? item.value.id : item.value;
      return typeof v === 'string' && v !== '' ? true : 'Must reference a document id.';
    }
    const v = item && typeof item === 'object' ? item.id : item;
    return typeof v === 'string' && v !== '' ? true : 'Must be a document id.';
  };
  if (field.hasMany) {
    if (value === null || value === undefined) return required ? REQUIRED : true;
    if (!Array.isArray(value)) return 'Must be a list of documents.';
    if (required && value.length === 0) return REQUIRED;
    for (const item of value) {
      const r = check(item);
      if (r !== true) return r;
    }
    return rows(field, value.length);
  }
  if (value === null || value === undefined || value === '') return required ? REQUIRED : true;
  return check(value);
}

function rows(field, n) {
  if (field.minRows !== undefined && n < field.minRows) {
    return `Needs at least ${field.minRows} ${field.minRows === 1 ? 'item' : 'items'}.`;
  }
  if (field.maxRows !== undefined && n > field.maxRows) {
    return `Allows at most ${field.maxRows} ${field.maxRows === 1 ? 'item' : 'items'}.`;
  }
  return true;
}

function hasText(node) {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.text === 'string' && node.text.trim() !== '') return true;
  if (node.type && node.type !== 'paragraph' && node.type !== 'text' && !Array.isArray(node.content)) return true;
  return Array.isArray(node.content) && node.content.some(hasText);
}
