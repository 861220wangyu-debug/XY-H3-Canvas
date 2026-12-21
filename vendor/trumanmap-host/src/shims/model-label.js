import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'ModelLabelShim',
  props: {
    model: { type: Object, default: undefined },
    modelKey: { type: String, default: '' },
  },
  render() {
    return h('span', { class: 'h3-model-label-shim' }, this.modelKey || '');
  },
});
