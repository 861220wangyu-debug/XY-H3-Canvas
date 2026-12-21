import { ref } from 'vue';

export const locale = ref('zh-CN');

export function markMessages(messages) {
  return messages;
}

function formatTemplate(value, values) {
  if (Array.isArray(value)) {
    return value.reduce((text, part, index) => text + part + (index < values.length ? String(values[index] ?? '') : ''), '');
  }
  if (typeof value === 'string') return value;
  return value == null ? '' : String(value);
}

export function translate(value, ...values) {
  return formatTemplate(value, values);
}

export function t(value, ...values) {
  return formatTemplate(value, values);
}

export function msg(value, ...values) {
  return formatTemplate(value, values);
}

export default { locale, markMessages, translate, t, msg };
