import { createApp } from 'vue';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './styles.css';

window.addEventListener('vite:preloadError', event => {
  event.preventDefault();
  if (!sessionStorage.getItem('h3-truman-reloaded')) {
    sessionStorage.setItem('h3-truman-reloaded', '1');
    window.location.reload();
  }
});
window.addEventListener('load', () => sessionStorage.removeItem('h3-truman-reloaded'));

createApp(App).use(ElementPlus).mount('#app');
