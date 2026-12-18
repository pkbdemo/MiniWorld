import { App } from './app';
import './styles.css';

function boot(): void {
  const scene = document.getElementById('scene')!;
  const ui = document.getElementById('ui')!;
  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2')) {
    ui.innerHTML = '<div class="nogl">這個瀏覽器不支援 WebGL 2，無法顯示 3D 星球。請改用最新版的 Chrome、Edge、Firefox 或 Safari。</div>';
    return;
  }
  new App(scene, ui);
}

boot();
