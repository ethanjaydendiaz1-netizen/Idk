// Toolbar button: open the game in a new tab (needs no permissions).
const api = globalThis.browser ?? globalThis.chrome;
api.action.onClicked.addListener(() => api.tabs.create({ url: api.runtime.getURL('index.html') }));
