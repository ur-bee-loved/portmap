import { h, icon, ICONS } from '../dom.js';
import { t } from '../i18n.js';
import { DEFAULT_CABLING, cablingOf } from '../model.js';

// "Status infra cabeada" as a tag. An empty or unidentified status is flagged
// with a warning mark, so a desk nobody has checked stands out.
export function cablingTag(status) {
  const c = cablingOf(status);
  const flagged = c.id === DEFAULT_CABLING;
  return h('span', {
    class: `tag${flagged ? ' flagged' : ''}`,
    dataset: { cabling: c.id },
    style: { '--state': c.color },
    title: flagged ? t('cabling.unidentifiedTitle') : `Status infra cabeada: ${c.label}`,
  }, flagged && icon(ICONS.warn, 11), c.label);
}
