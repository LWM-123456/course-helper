'use strict';

chrome.runtime.onMessage.addListener(function (message, sender) {
  if (!message || message.type !== 'courseHelperCompletion' || sender.id !== chrome.runtime.id ||
      !sender.tab || !Number.isInteger(sender.tab.id) || !(sender.frameId > 0) ||
      (sender.documentLifecycle && sender.documentLifecycle !== 'active') ||
      !['video', 'ppt', 'manual'].includes(message.reason) || !Number.isFinite(message.completedAt)) return;

  chrome.tabs.sendMessage(sender.tab.id, {
    type: 'courseHelperFrameCompletion',
    reason: message.reason,
    completedAt: message.completedAt
  }, { frameId: 0 }).catch(function () {
    // The course page may have navigated while the frame sent its message.
  });
});
