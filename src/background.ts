import { installBadgeWorker } from './badge-worker';
import { installAutomaticDetection } from './automatic';

const badges = installBadgeWorker();
installAutomaticDetection(badges);

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
});

chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
});
