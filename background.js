const VWO_ADMIN_BASE = 'https://v2.visualwebsiteoptimizer.com';
const TOKEN_MAX_AGE_MS = 30 * 60 * 1000;

function isVwoAppTab(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return (
      (host === 'app.vwo.com' ||
        host.endsWith('.vwo.com') ||
        host === 'app.wingify.com' ||
        host.endsWith('.wingify.com')) &&
      !/\/access/i.test(url) &&
      !host.includes('visualwebsiteoptimizer.com')
    );
  } catch (_) {
    return false;
  }
}

function isGlobalModalTab(url) {
  if (!url) return false;
  try {
    return url.startsWith(chrome.runtime.getURL('global-modal.html'));
  } catch (_) {
    return false;
  }
}

function openGlobalModal(tab) {
  const modalUrl = new URL(chrome.runtime.getURL('global-modal.html'));
  if (tab && tab.url && !isGlobalModalTab(tab.url)) {
    modalUrl.searchParams.set('returnUrl', tab.url);
  }
  const href = modalUrl.href;
  if (tab && tab.id) {
    if (isGlobalModalTab(tab.url)) return;
    chrome.tabs.update(tab.id, { url: href });
    return;
  }
  chrome.tabs.create({ url: href });
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'open-vwo-impersonate') return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    openGlobalModal();
    return;
  }

  if (isVwoAppTab(tab.url)) {
    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'openModal' });
      return;
    } catch (_) {
      // Content script not ready — fall through to global modal
    }
  }

  openGlobalModal(tab);
});

function isLoginPageHtml(html, url) {
  if (!html) return true;
  if (url && /login\.php/i.test(url)) return true;

  return (
    /var\s+page\s*=\s*["']login["']/i.test(html) ||
    /id=["']logincontainer["']/i.test(html) ||
    /<title>\s*Login\s*::/i.test(html) ||
    (/name=["']username["']/i.test(html) && /name=["']password["']/i.test(html)) ||
    /google accounts|gcp-web|Sign in with Google/i.test(html)
  );
}

function extractVwoTokenFromHtml(html) {
  if (isLoginPageHtml(html)) return null;

  const patterns = [
    /name=["']vwotoken["'][^>]*value=["']([^"']+)["']/i,
    /value=["']([^"']+)["'][^>]*name=["']vwotoken["']/i,
    /vwotoken['"]?\s*[:=]\s*['"]([a-f0-9]{32})['"]/i,
    /["']vwotoken["']\s*:\s*["']([a-f0-9]{32})["']/i,
    /vwotoken=([a-f0-9]{32})/i
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return match[1];
  }

  return null;
}

function clearCachedToken() {
  return chrome.storage.local.remove(['vwoAdminToken', 'vwoAdminTokenAt']);
}

function getCachedToken() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['vwoAdminToken', 'vwoAdminTokenAt'], (result) => {
      if (!result.vwoAdminToken || !result.vwoAdminTokenAt) {
        resolve(null);
        return;
      }

      if (Date.now() - result.vwoAdminTokenAt > TOKEN_MAX_AGE_MS) {
        resolve(null);
        return;
      }

      resolve(result.vwoAdminToken);
    });
  });
}

function cacheToken(token) {
  chrome.storage.local.set({
    vwoAdminToken: token,
    vwoAdminTokenAt: Date.now()
  });
}

async function getTokenFromOpenAdminTab() {
  const tabs = await chrome.tabs.query({ url: `${VWO_ADMIN_BASE}/*` });

  for (const tab of tabs) {
    if (!tab.id) continue;

    // Skip obvious login tabs
    if (tab.url && /login\.php/i.test(tab.url)) continue;

    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const html = document.documentElement.innerHTML;
          const url = location.href;
          const isLogin =
            /login\.php/i.test(url) ||
            /var\s+page\s*=\s*["']login["']/i.test(html) ||
            !!document.getElementById('logincontainer') ||
            /<title>\s*Login\s*::/i.test(html) ||
            (!!document.querySelector('input[name="username"]') &&
              !!document.querySelector('input[name="password"]'));

          if (isLogin) return { loggedIn: false, token: null };

          const input = document.querySelector('input[name="vwotoken"]');
          if (input && input.value) return { loggedIn: true, token: input.value };

          if (typeof window.vwotoken === 'string' && window.vwotoken) {
            return { loggedIn: true, token: window.vwotoken };
          }

          const patterns = [
            /name=["']vwotoken["'][^>]*value=["']([^"']+)["']/i,
            /value=["']([^"']+)["'][^>]*name=["']vwotoken["']/i,
            /vwotoken['"]?\s*[:=]\s*['"]([a-f0-9]{32})['"]/i,
            /["']vwotoken["']\s*:\s*["']([a-f0-9]{32})["']/i,
            /vwotoken=([a-f0-9]{32})/i
          ];

          const sources = [html];
          for (const script of document.scripts) {
            sources.push(script.textContent);
          }

          for (const source of sources) {
            for (const pattern of patterns) {
              const match = source.match(pattern);
              if (match) return { loggedIn: true, token: match[1] };
            }
          }

          return { loggedIn: false, token: null };
        }
      });

      const result = results[0] && results[0].result;
      if (result && result.loggedIn && result.token) {
        cacheToken(result.token);
        return result.token;
      }
    } catch (error) {
      console.warn('Could not read vwotoken from tab', tab.id, error.message);
    }
  }

  return null;
}

async function fetchAdminPage() {
  const response = await fetch(`${VWO_ADMIN_BASE}/admin/`, {
    credentials: 'include',
    headers: {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    },
    redirect: 'follow'
  });

  const html = await response.text();
  return { response, html };
}

async function getVwoToken(manualToken) {
  if (manualToken) {
    cacheToken(manualToken);
    return manualToken;
  }

  // Prefer a live check against /admin/ so a cached login-page token can't fool us
  const { response, html } = await fetchAdminPage();
  const finalUrl = response.url || '';

  if (isLoginPageHtml(html, finalUrl)) {
    await clearCachedToken();
    throw new Error(
      'Not logged in to VWO admin. Click Login to Admin, sign in with your credentials, then click Refresh.'
    );
  }

  const token = extractVwoTokenFromHtml(html);
  if (token) {
    cacheToken(token);
    return token;
  }

  // Fall back to an already-open authenticated admin tab
  const fromTab = await getTokenFromOpenAdminTab();
  if (fromTab) return fromTab;

  const cached = await getCachedToken();
  if (cached) return cached;

  throw new Error(
    'Could not find vwotoken. Open the VWO admin panel in a browser tab after signing in, then retry.'
  );
}

async function grantImpersonationPermission(data) {
  const vwotoken = await getVwoToken(data.vwoToken);

  const body = new URLSearchParams({
    vwotoken,
    action: 'grant_impersonation_permission',
    'data[account_id]': String(data.accountId),
    'data[user_id]': data.userId ? String(data.userId) : 'NaN',
    'data[impersonation_permission_id]': String(data.permissionId ?? '0'),
    'data[validity]': String(data.validity),
    'data[reason]': String(data.reason),
    'data[impersonator_email_id]': String(data.impersonatorEmailId)
  });

  const response = await fetch(`${VWO_ADMIN_BASE}/admin/actions.php`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Accept': '*/*',
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      'Origin': VWO_ADMIN_BASE,
      'Referer': `${VWO_ADMIN_BASE}/admin/`
    },
    body: body.toString()
  });

  const text = await response.text();
  let parsed = null;

  try {
    parsed = JSON.parse(text);
  } catch (_) {
  }

  return {
    ok: response.ok,
    status: response.status,
    text,
    parsed
  };
}

const VWO_CACHE_ORIGINS = [
  'https://app.vwo.com',
  'https://app.wingify.com',
  'https://v2.visualwebsiteoptimizer.com'
];

function isVwoFamilyHost(hostname) {
  if (!hostname) return false;
  return (
    hostname === 'app.vwo.com' ||
    hostname.endsWith('.vwo.com') ||
    hostname === 'app.wingify.com' ||
    hostname.endsWith('.wingify.com') ||
    hostname === 'v2.visualwebsiteoptimizer.com' ||
    hostname.endsWith('.visualwebsiteoptimizer.com')
  );
}

async function collectVwoOrigins(extraOrigins) {
  const origins = new Set(VWO_CACHE_ORIGINS);
  (extraOrigins || []).forEach((origin) => {
    if (origin) origins.add(origin);
  });

  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.url) continue;
      try {
        const url = new URL(tab.url);
        if (isVwoFamilyHost(url.hostname)) origins.add(url.origin);
      } catch (_) {}
    }
  } catch (_) {}

  return [...origins];
}

async function clearOriginSiteData(origins) {
  const siteData = {
    cacheStorage: true,
    cookies: true,
    fileSystems: true,
    indexedDB: true,
    localStorage: true,
    serviceWorkers: true
  };
  const errors = [];

  // Origin filter only supports cookies/storage/cache — do not mix unsupported types
  try {
    await chrome.browsingData.remove({ origins }, siteData);
  } catch (error) {
    errors.push(error.message || String(error));
    for (const origin of origins) {
      try {
        await chrome.browsingData.remove({ origins: [origin] }, siteData);
      } catch (originError) {
        errors.push(`${origin}: ${originError.message || originError}`);
      }
    }
  }

  // Origin-scoped HTTP cache (supported for cookies/storage/cache family)
  try {
    await chrome.browsingData.remove({ origins }, { cache: true });
  } catch (error) {
    errors.push(`origin-cache: ${error.message || error}`);
  }

  return errors;
}

async function clearVwoCaches(extraOrigins) {
  const origins = await collectVwoOrigins(extraOrigins);
  const errors = await clearOriginSiteData(origins);

  // Shared disk cache — needed after host switches; origins filter is incomplete alone
  try {
    await chrome.browsingData.removeCache({});
  } catch (error) {
    errors.push(`disk-cache: ${error.message || error}`);
  }

  return {
    success: errors.length === 0,
    origins,
    error: errors.length ? errors.join('; ') : undefined,
    errors
  };
}

async function reloadTabBypassCache(tabId) {
  if (!tabId) return false;
  try {
    await chrome.tabs.reload(tabId, { bypassCache: true });
    return true;
  } catch (_) {
    return false;
  }
}

async function clearPageStorageInTab(tabId) {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        try { localStorage.clear(); } catch (_) {}
        try { sessionStorage.clear(); } catch (_) {}
        const tasks = [];
        try {
          if (window.caches && caches.keys) {
            tasks.push(caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))));
          }
        } catch (_) {}
        try {
          if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
            tasks.push(
              navigator.serviceWorker.getRegistrations().then((regs) =>
                Promise.all(regs.map((reg) => reg.unregister()))
              )
            );
          }
        } catch (_) {}
        return Promise.all(tasks).catch(() => {});
      }
    });
  } catch (_) {}
}

chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
  if (request.action === 'testListAttributeValue') {
    const { accountId, listKey, value } = request;
    const url = new URL('https://dev.visualwebsiteoptimizer.com/list');
    url.searchParams.set('a', String(accountId));
    url.searchParams.set('list', String(listKey));
    url.searchParams.set('attr', String(value));
    url.searchParams.set('accountId', String(accountId));

    fetch(url.toString(), {
      headers: { Accept: 'application/json, text/plain, */*' },
      credentials: 'omit'
    })
      .then(async (response) => {
        const text = await response.text();
        sendResponse({ ok: response.ok, status: response.status, url: url.toString(), text });
      })
      .catch((error) => sendResponse({ error: error.message, url: url.toString() }));
    return true;
  }

  if (request.action === 'navigateAccess') {
    const url = request.url;
    const tabId = sender.tab && sender.tab.id;
    if (!url || !tabId) {
      sendResponse({ success: false, error: 'Missing url or tab' });
      return false;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        sendResponse({ success: false, error: 'Refusing non-HTTPS access URL' });
        return false;
      }
      if (!/\/access\/?/i.test(parsed.pathname)) {
        sendResponse({ success: false, error: 'Refusing non-access URL' });
        return false;
      }
      if (!(parsed.hostname.endsWith('vwo.com') || parsed.hostname.endsWith('wingify.com'))) {
        sendResponse({ success: false, error: 'Refusing non-VWO host' });
        return false;
      }
    } catch (error) {
      sendResponse({ success: false, error: error.message || String(error) });
      return false;
    }

    chrome.tabs.update(tabId, { url }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.action === 'clearVwoCaches') {
    const extra = [];
    if (request.origin) extra.push(request.origin);
    if (sender.tab && sender.tab.url) {
      try {
        extra.push(new URL(sender.tab.url).origin);
      } catch (_) {}
    }

    const tabId = request.reloadTabId || (sender.tab && sender.tab.id) || null;
    const shouldReload = request.reload !== false && !!tabId;

    (async () => {
      if (tabId) await clearPageStorageInTab(tabId);
      const result = await clearVwoCaches(extra);
      let reloaded = false;
      if (shouldReload) {
        reloaded = await reloadTabBypassCache(tabId);
      }
      sendResponse({ ...result, reloaded });
    })().catch((error) => {
      sendResponse({ success: false, error: error.message, reloaded: false });
    });
    return true;
  }

  if (request.action === 'executeScript') {
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      function: () => ({ accountId: document.title })
    }).then(result => {
      sendResponse({ accountId: result[0].result.accountId });
    }).catch(error => {
      console.error('Script execution failed:', error.message);
      sendResponse({ error: error.message });
    });
    return true;
  }

  if (request.action === 'openAdminLogin') {
    chrome.tabs.create({
      url: `${VWO_ADMIN_BASE}/login.php#account:~:text=Grant%20Impersonation%20Permission`
    });
    sendResponse({ success: true });
    return false;
  }

  if (request.action === 'checkAdminSession') {
    getVwoToken(request.manualToken)
      .then(token => sendResponse({ success: true, hasToken: true, tokenPreview: token.slice(0, 8) + '…' }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'grantImpersonationPermission') {
    grantImpersonationPermission(request.data)
      .then(result => sendResponse({ success: true, result }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'exitImpersonate') {
    // Prefer caller-provided base; otherwise derive from the tab so TA stays on TA.
    let authBase = request.authBaseUrl;
    if (!authBase && sender.tab && sender.tab.url) {
      try {
        const tabUrl = new URL(sender.tab.url);
        if (tabUrl.hostname.endsWith('wingify.com') || tabUrl.hostname.endsWith('vwo.com')) {
          authBase = `${tabUrl.origin}/`;
        }
      } catch (_) {}
    }
    if (!authBase) {
      authBase = 'https://app.vwo.com/';
    }
    const email = request.email;

    if (!email) {
      sendResponse({ success: false, error: 'Original email is required for SSO re-login.' });
      return false;
    }

    // 1) Get SSO redirect while session still exists
    // 2) Logout to clear impersonation
    // 3) Navigate to IdP / app home — never /access (that is impersonation)
    fetch(authBase + 'login/sso', {
      method: 'POST',
      headers: {
        'Accept': 'application/json, */*',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ username: email }),
      credentials: 'include'
    })
      .then(async (response) => {
        let data = {};
        const text = await response.text();
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (_) {
          }
        }

        const ssoUrl = data.url || data.redirectUrl || data.redirect_url;
        let redirectUrl = null;

        if (ssoUrl) {
          const parsed = new URL(ssoUrl);
          if (parsed.protocol !== 'https:') {
            throw new Error('SSO returned a non-HTTPS redirect');
          }
          redirectUrl = ssoUrl;
        } else if (response.ok) {
          redirectUrl = authBase;
        } else {
          throw new Error(data.message || data.error || ('SSO failed (HTTP ' + response.status + ')'));
        }

        // Clear impersonated session, then send user through SSO / home
        await fetch(authBase + 'logout', {
          method: 'GET',
          credentials: 'include',
          redirect: 'manual'
        }).catch(() => {});

        sendResponse({ success: true, redirectUrl });
      })
      .catch((error) => {
        console.error('Error during impersonation exit:', error);
        sendResponse({ success: false, error: error.message });
      });

    return true;
  }
});
