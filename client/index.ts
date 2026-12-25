import { registerRootComponent } from 'expo';

import App from './App';
import './src/arenaTiles.css';
import { installGamePreloading } from './src/preloadGames';
import { installLowQualityGuard } from './src/lowQualityGuard';
import './src/graphicsQuality';

if (typeof document !== 'undefined') {
  document.title = 'Game Arena';
  installLowQualityGuard();
  installGamePreloading();
}

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
