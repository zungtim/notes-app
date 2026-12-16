// Optional host bridge only. Never send note data, paths or exception messages.
const TIMEOUT = '保存超时，请保持窗口打开，确认保存状态后重试。';
const SAVE_ERROR = '笔记尚未保存，请点击保存状态重试。';

function closeBlocker({state, imagesUploading, hasOpenForm, paneDragging}) {
  if (!state.db) return '笔记尚未载入，请稍后重试。';
  if (state.conflict) return '请先处理笔记版本冲突。';
  if (imagesUploading()) return '图片正在保存，请稍后重试。';
  if (state.importing || state.readingBackup) return '正在导入笔记，请稍后重试。';
  if (state.exporting || state.fileExports) return '正在导出文件，请稍后重试。';
  if (state.deletingTopic) return '正在处理主题，请稍后重试。';
  if (hasOpenForm()) return '有尚未提交的表单，请先保存或取消。';
  if (state.graph?.preview) return '请先应用或取消白板排版预览。';
  if (state.graph?.pointer || state.graph?.dragConnect || paneDragging()) return '请先结束拖动操作。';
  return '';
}

// Poll only while a host close is pending. The existing save operation may
// finish an older revision first, leaving a newer edit to be saved separately.
async function drain(hooks, deadline) {
  const {state, localState, commitPendingEditFields, save, preferenceFailures, persistPreference} = hooks;
  const failures = state.failedWrites;
  const blocked = closeBlocker(hooks);
  if (blocked) return blocked;
  if (state.boardUI?.finish() === false || state.boardUI?.dirty) return '白板输入尚未保存，请先完成或取消。';
  commitPendingEditFields();
  // Retry earlier preference failures once. Never retry a failed save in a
  // loop, and never acknowledge a write just because the queue is now empty.
  if (!localState.pending) {
    for (const key of [...preferenceFailures]) persistPreference(key, localState.preferences[key]);
  }
  while (performance.now() < deadline) {
    const reason = closeBlocker(hooks);
    if (reason) return reason;
    if (state.failedWrites !== failures) return SAVE_ERROR;
    if (state.graph?.viewTimer) state.graph.emitViewChange();
    if (!state.saving && state.dirty) {
      const change = state.change;
      await save();
      if (state.dirty && change === state.change) return closeBlocker(hooks) || SAVE_ERROR;
      continue;
    }
    if (!state.saving && !localState.pending) {
      if (preferenceFailures.size) return '布局尚未保存，请检查本机服务后重试。';
      if (state.boardUI?.dirty) return '白板输入尚未保存，请先完成或取消。';
      return '';
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return TIMEOUT;
}

export function installDesktopClose(webview, hooks, timeoutMs = 5700) {
  if (!webview?.addEventListener || !webview.postMessage) return;
  let active = null;
  webview.addEventListener('message', async event => {
    const match = typeof event.data === 'string' && /^notes:close:([0-9]{1,19})$/.exec(event.data);
    if (!match) return;
    const id = match[1];
    if (active !== null) {
      if (active !== id) webview.postMessage(`notes:blocked:${id}:正在确认保存状态，请稍后重试。`);
      return;
    }
    active = id;
    const deadline = performance.now() + timeoutMs;
    let timer, reason;
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, TIMEOUT); });
      reason = await Promise.race([drain(hooks, deadline), timeout]);
      if (performance.now() >= deadline) reason = TIMEOUT;
    } catch {
      reason = SAVE_ERROR;
    } finally {
      clearTimeout(timer);
      active = null;
    }
    webview.postMessage(reason ? `notes:blocked:${id}:${reason}` : `notes:ok:${id}`);
  });
  webview.postMessage('notes:ready');
}
