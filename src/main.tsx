import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { hideBootSplash } from './lib/boot-splash';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Два кадра после render: за первый React успевает выложить дерево, за второй
// браузер показывает его, и только тогда закрывающий экран можно убирать.
requestAnimationFrame(() => requestAnimationFrame(() => hideBootSplash()));
