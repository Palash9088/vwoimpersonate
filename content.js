// Returns the base URL of the current domain (works on *.vwo.com and *.wingify.com)
// e.g. https://app.wingify.com/ or https://vwotestapp12.wingify.com/
// Must use location.origin — hash-router URLs are "...com/#/..." (no ".com/") so
// string-slicing on ".com/" incorrectly falls back to app.vwo.com.
function getVwoBaseUrl() {
  if (window.location && window.location.origin && window.location.origin !== 'null') {
    return `${window.location.origin}/`;
  }
  return 'https://app.vwo.com/';
}

// Returns the auth base URL for logout/SSO.
// Must stay on the current origin (including testapps like vwotestapp41.wingify.com).
// Using app.wingify.com / app.vwo.com while on a TA logs out the wrong host and
// drops the TA session across browsers.
function getAuthBaseUrl() {
  if (window.location && window.location.origin && window.location.origin !== 'null') {
    const host = window.location.hostname;
    if (host.endsWith('wingify.com') || host.endsWith('vwo.com')) {
      return `${window.location.origin}/`;
    }
  }
  return 'https://app.vwo.com/';
}

let VWoImpLoginData = {
  featureData: {},
  createImpersonateLoader: function () {
    // Create a container for our shadow DOM
    const loaderContainer = document.createElement('div');
    loaderContainer.id = 'vwo-impersonate-loader-container';
    document.body.appendChild(loaderContainer);

    // Create a shadow DOM
    const shadow = loaderContainer.attachShadow({ mode: 'closed' });

    // Create the loader HTML
    const loaderHTML = `
        <div class="loader" style="display:none;">
          <div class="loader-content">
            <div class="spinner"></div>
            <p>Exiting impersonation...</p>
          </div>
        </div>
      `;

    // Create the loader CSS
    const loaderCSS = `
        .loader {
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-color: rgba(0, 0, 0, 0.5);
          display: flex;
          justify-content: center;
          align-items: center;
          z-index: 9999;
        }
        .loader-content {
          background-color: white;
          padding: 20px;
          border-radius: 5px;
          text-align: center;
        }
        .spinner {
          border: 4px solid #f3f3f3;
          border-top: 4px solid #3498db;
          border-radius: 50%;
          width: 40px;
          height: 40px;
          animation: spin 1s linear infinite;
          margin: 0 auto 10px;
        }
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `;

    // Add the HTML and CSS to the shadow DOM
    const styleElement = document.createElement('style');
    styleElement.textContent = loaderCSS;
    shadow.appendChild(styleElement);
    
    // Add the HTML content
    shadow.innerHTML += loaderHTML;

    // Function to show the loader
    function showLoader() {
      shadow.querySelector('.loader').style.display = 'flex';
    }

    // Function to hide the loader
    function hideLoader() {
      shadow.querySelector('.loader').style.display = 'none';
    }

    return { showLoader, hideLoader };
  },
  exitImpersonate: function () {
    const impersonateLoader = VWoImpLoginData.createImpersonateLoader();
    impersonateLoader.showLoader();

    chrome.storage.local.get(['originalAccountId', 'originalEmail'], function (result) {
      const accountId = result.originalAccountId;
      const email = result.originalEmail;

      if (!accountId || !email) {
        impersonateLoader.hideLoader();
        VWoImpLoginData.displayErrorMessage(
          'Configuration Required',
          'Please set your Original Account ID and Email in the extension settings.\nClick the extension icon and save both fields.'
        );
        return;
      }

      if (!isExtensionContextValid()) {
        impersonateLoader.hideLoader();
        showExtensionReloadBanner();
        return;
      }

      // Background handles logout + SSO so cookies work across domains
      chrome.runtime.sendMessage({
        action: 'exitImpersonate',
        email,
        accountId,
        authBaseUrl: getAuthBaseUrl()
      }, function (response) {
        if (chrome.runtime.lastError) {
          impersonateLoader.hideLoader();
          VWoImpLoginData.displayErrorMessage(
            'Exit Impersonation Failed',
            chrome.runtime.lastError.message
          );
          return;
        }

        if (response && response.success && response.redirectUrl) {
          updateAccountSettings(accountId);
          window.location.href = response.redirectUrl;
          return;
        }

        impersonateLoader.hideLoader();
        VWoImpLoginData.displayErrorMessage(
          'Exit Impersonation Failed',
          (response && response.error) || 'Logout/SSO did not complete. Please try again.'
        );
      });
    });
  },
  // Add a function to display error messages
  displayErrorMessage: function(title, message) {
    // Create the error message container
    const errorMessage = document.createElement('div');
    errorMessage.style.position = 'fixed';
    errorMessage.style.top = '50%';
    errorMessage.style.left = '50%';
    errorMessage.style.transform = 'translate(-50%, -50%)';
    errorMessage.style.backgroundColor = 'white';
    errorMessage.style.padding = '20px';
    errorMessage.style.borderRadius = '5px';
    errorMessage.style.boxShadow = '0 0 10px rgba(0,0,0,0.3)';
    errorMessage.style.zIndex = '10000';
    
    // Create the title element
    const titleEl = document.createElement('h3');
    titleEl.style.marginTop = '0';
    titleEl.style.color = '#f44336';
    titleEl.textContent = title;
    errorMessage.appendChild(titleEl);
    
    // Create the message elements (split by newlines)
    const messageLines = message.split('\n');
    messageLines.forEach(line => {
      const paragraph = document.createElement('p');
      paragraph.textContent = line;
      errorMessage.appendChild(paragraph);
    });
    
    // Create the close button
    const closeButton = document.createElement('button');
    closeButton.id = 'closeErrorMessage';
    closeButton.style.backgroundColor = '#f44336';
    closeButton.style.color = 'white';
    closeButton.style.border = 'none';
    closeButton.style.padding = '8px 16px';
    closeButton.style.borderRadius = '4px';
    closeButton.style.cursor = 'pointer';
    closeButton.textContent = 'Close';
    errorMessage.appendChild(closeButton);
    
    // Add to document
    document.body.appendChild(errorMessage);
    
    // Add event listener
    closeButton.addEventListener('click', function() {
      document.body.removeChild(errorMessage);
    });
  },
  // Impersonation must be a top-level /access navigation so the server can set the
  // session cookie. Soft fetch+hash (used briefly to avoid loader flash) breaks on
  // app.wingify.com / app.vwo.com because the SPA keeps the old in-memory session.
  // Prefer chrome.tabs.update (same as typing /access in the omnibox) over
  // in-page location.assign — SPA listeners / open modal state can interfere.
  switchAccount: function (accountId) {
    const id = String(accountId || '').trim();
    if (!id) return;
    if (window.__vwoImpNavigatingAccess) return;
    window.__vwoImpNavigatingAccess = true;

    updateAccountSettings(id);
    window.__vwoImpSwitching = true;

    if (typeof closeModal === 'function') {
      try { closeModal(); } catch (_) {}
    }
    const dock = document.getElementById('vwoImpSideDock');
    if (dock) dock.classList.remove('vwo-open');

    const accessUrl = `${getVwoBaseUrl()}access?accountId=${encodeURIComponent(id)}`;

    const fallbackAssign = () => {
      try {
        window.location.assign(accessUrl);
      } catch (_) {
        window.location.href = accessUrl;
      }
    };

    if (!isExtensionContextValid()) {
      fallbackAssign();
      return;
    }

    chrome.runtime.sendMessage(
      { action: 'navigateAccess', url: accessUrl },
      function (response) {
        if (chrome.runtime.lastError || !response || !response.success) {
          fallbackAssign();
        }
        // On success the tab navigates away; flag resets on next page load.
      }
    );
  },
  impersonateDefaultAccount: function() {
    chrome.storage.local.get(['defaultAccountId'], function(result) {
      if (result.defaultAccountId) {
        VWoImpLoginData.switchAccount(result.defaultAccountId);
      } else {
        console.error('No default account set. Please set a default account in the extension settings.');
        alert('No default account set. Please set a default account in the extension settings.');
      }
    });
  },
  filterProperties: function (obj) {
    const filteredObj = {};
    for (let key in obj) {
      if (key.startsWith('is') || key.startsWith('has')) {
        filteredObj[key] = obj[key];
      }
    }
    return filteredObj;
  },
  convertToUTC: function (timezone, timezoneOffset) {
    try {
      // Get current date in ISO format
      const now = new Date();
      const isoDate = now.toISOString();
      
      // Create a date string in ISO format for the specified timezone
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const day = String(now.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}T00:00:00.000Z`;
      
      // Create a date object in the specified timezone
      const dateInTimezone = new Date(dateStr);
      
      // Convert to UTC considering the timezone offset
      const utcMillis = dateInTimezone.getTime() - (parseFloat(timezoneOffset) * 60 * 60 * 1000);
      const utcDate = new Date(utcMillis);
      
      // Format the UTC time in ISO format
      const formattedTime = utcDate.toISOString().replace('T', ' ').replace('Z', '');
      
      return formattedTime;
    } catch (error) {
      console.error('Error in convertToUTC:', error);
      return '';
    }
  },

  updateAccountDetails: function (skipImpersonationUI) {
    fetch('/login')
      .then(response => {
        if (!response.ok) {
          throw new Error('Network response was not ok');
        }
        return response.json();
      })
      .then(data => {
        const accountId = data.accountId;
        const currentAccountName = data.currentAccount ? data.currentAccount.name : 'Unknown';
        
        if (!accountId) {
          console.error("No accountId found in API response");
          return;
        }

        safeStorageAccess(() => {
          chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
            chrome.storage.local.set({ currentAccountId: accountId }, function() {
              if (chrome.runtime.lastError) {
                console.warn('Chrome storage error:', chrome.runtime.lastError);
                return;
              }

              syncCampIntCacheForAccount(accountId);
              VWoImpLoginData.currentAccountId = accountId;

              if (skipImpersonationUI !== true) {
                changeColorOfheader(accountId);
                showImpersonateStatus();
              }
            });
          });
        });
      })
      .catch(error => {
        console.error('Error fetching account details:', error);
      });
  },
  checkFeature: function () {
    const searchInput   = document.getElementById('searchInput');
    const dropdown      = document.getElementById('vwoFeatureDropdown');
    const list          = document.getElementById('vwoFeatureList');
    const selectedDiv   = document.getElementById('selected-value');
    const wrap          = document.getElementById('vwoFeatureWrap');

    if (!searchInput || !dropdown || !list) return;

    // Guard against duplicate initialisation
    if (searchInput.dataset.vwoInited) {
      // Just refresh the list with new data
      renderList(searchInput.value);
      return;
    }
    searchInput.dataset.vwoInited = '1';

    let activeIdx = -1;

    function renderList(term) {
      const keys = Object.keys(VWoImpLoginData.featureData)
        .filter(k => k.toLowerCase().includes((term || '').toLowerCase()));
      list.innerHTML = '';
      activeIdx = -1;

      if (!keys.length) {
        list.innerHTML = '<li class="vwo-ff-empty">No flags found</li>';
        dropdown.classList.add('show');
        return;
      }

      keys.forEach((key, i) => {
        const val = VWoImpLoginData.featureData[key];
        const li  = document.createElement('li');
        li.className   = 'vwo-ff-item';
        li.dataset.key = key;
        li.setAttribute('role', 'option');

        const name  = document.createElement('span');
        name.className   = 'vwo-ff-name';
        name.textContent = key;

        const badge = document.createElement('span');
        badge.className   = 'vwo-ff-badge ' + (val ? 'vwo-ff-on' : 'vwo-ff-off');
        badge.textContent = val ? 'true' : 'false';

        li.appendChild(name);
        li.appendChild(badge);

        li.addEventListener('mousedown', (e) => {
          e.preventDefault(); // keep focus on input
          selectItem(key);
        });
        li.addEventListener('mousemove', () => setActive(i));

        list.appendChild(li);
      });

      dropdown.classList.add('show');
    }

    function setActive(idx) {
      const items = list.querySelectorAll('.vwo-ff-item');
      items.forEach(el => el.classList.remove('vwo-ff-active'));
      activeIdx = idx;
      if (items[idx]) {
        items[idx].classList.add('vwo-ff-active');
        items[idx].scrollIntoView({ block: 'nearest' });
      }
    }

    function selectItem(key) {
      searchInput.value = key;
      const val = VWoImpLoginData.featureData[key];
      selectedDiv.innerHTML =
        `<span class="vwo-ff-result-key">${key}</span>` +
        `<span class="vwo-ff-badge ${val ? 'vwo-ff-on' : 'vwo-ff-off'}">${val ? 'true' : 'false'}</span>`;
      dropdown.classList.remove('show');
      activeIdx = -1;
    }

    searchInput.addEventListener('input', () => renderList(searchInput.value));

    searchInput.addEventListener('focus', () => renderList(searchInput.value));

    searchInput.addEventListener('keydown', (e) => {
      const items = list.querySelectorAll('.vwo-ff-item');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(Math.min(activeIdx + 1, items.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(Math.max(activeIdx - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[activeIdx]) selectItem(items[activeIdx].dataset.key);
      } else if (e.key === 'Escape') {
        dropdown.classList.remove('show');
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (!wrap.contains(e.target)) dropdown.classList.remove('show');
    });
  }
}

// Helper function to safely access chrome.storage
function showExtensionReloadBanner() {
  if (document.getElementById('vwoExtReloadBanner')) return;
  const banner = document.createElement('div');
  banner.id = 'vwoExtReloadBanner';
  banner.style.cssText = `
    position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
    background: #323232; color: #fff; padding: 12px 20px; border-radius: 6px;
    font-size: 13px; font-family: sans-serif; z-index: 2147483647;
    box-shadow: 0 4px 12px rgba(0,0,0,0.3); display: flex; align-items: center; gap: 12px;
  `;
  banner.innerHTML = `
    <span>⚠️ VWO Impersonate was updated. Please refresh this page.</span>
    <button onclick="location.reload()" style="
      background:#fff; color:#323232; border:none; border-radius:4px;
      padding:5px 12px; cursor:pointer; font-weight:bold; font-size:12px;
    ">Refresh</button>
  `;
  document.body.appendChild(banner);
}

function isExtensionContextValid() {
  try {
    return !!(chrome && chrome.runtime && chrome.runtime.id);
  } catch (e) {
    return false;
  }
}

function safeStorageAccess(callback) {
  try {
    if (!isExtensionContextValid()) {
      showExtensionReloadBanner();
      return;
    }
    if (chrome && chrome.storage && chrome.storage.local) {
      callback();
    } else {
      console.warn('Chrome storage is not available');
    }
  } catch (error) {
    if (error.message && error.message.includes('Extension context invalidated')) {
      showExtensionReloadBanner();
    } else {
      console.warn('Storage access error:', error);
    }
  }
}

const VWO_CAMP_INT_CACHE_KEY = 'vwoCampIntCacheByAccount';
const VWO_CAMP_INT_CACHE_TTL_MS = 15 * 60 * 1000;
const VWO_CAMP_INT_CACHE_MAX_ACCOUNTS = 5;

function isCampIntCacheFresh(cached) {
  if (!cached || !cached.fetchedAt) return false;
  const fetchedAt = Date.parse(cached.fetchedAt);
  return Number.isFinite(fetchedAt) && (Date.now() - fetchedAt) < VWO_CAMP_INT_CACHE_TTL_MS;
}

function pruneCampIntCacheMap(stored) {
  const fresh = Object.keys(stored || {})
    .map((accountId) => stored[accountId])
    .filter((entry) => entry && isCampIntCacheFresh(entry) && Array.isArray(entry.campaigns))
    .sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt))
    .slice(0, VWO_CAMP_INT_CACHE_MAX_ACCOUNTS);
  const next = {};
  fresh.forEach((entry) => {
    next[String(entry.accountId)] = entry;
  });
  return next;
}

function campIntStorage(run) {
  return new Promise((resolve) => {
    if (!isExtensionContextValid() || !chrome.storage || !chrome.storage.local) {
      resolve(null);
      return;
    }
    try {
      run(resolve);
    } catch (_) {
      resolve(null);
    }
  });
}

function readCampIntCacheMap() {
  return campIntStorage((resolve) => {
    chrome.storage.local.get([VWO_CAMP_INT_CACHE_KEY, 'vwoCampIntCache'], (result) => {
      if (chrome.runtime.lastError) {
        resolve({});
        return;
      }
      const map = result && result[VWO_CAMP_INT_CACHE_KEY];
      const stored = map && typeof map === 'object' && !Array.isArray(map) ? { ...map } : {};
      const legacy = result && result.vwoCampIntCache;
      if (legacy && typeof legacy === 'object' && legacy.accountId != null && !stored[String(legacy.accountId)]) {
        stored[String(legacy.accountId)] = legacy;
      }
      resolve(pruneCampIntCacheMap(stored));
    });
  });
}

async function readCampIntCacheForAccount(accountId) {
  const requestAccountId = String(accountId || '').trim();
  if (!requestAccountId) return null;
  const stored = await readCampIntCacheMap();
  const cached = stored[requestAccountId];
  if (
    cached &&
    String(cached.accountId || '') === requestAccountId &&
    Array.isArray(cached.campaigns) &&
    isCampIntCacheFresh(cached)
  ) {
    return cached;
  }
  return null;
}

function writeCampIntCache(data) {
  const accountId = String(data && data.accountId || '').trim();
  if (!accountId) return Promise.resolve(false);
  return readCampIntCacheMap().then((stored) => campIntStorage((resolve) => {
    stored[accountId] = data;
    const next = pruneCampIntCacheMap(stored);
    chrome.storage.local.set({ [VWO_CAMP_INT_CACHE_KEY]: next }, () => {
      resolve(!chrome.runtime.lastError);
    });
  }));
}

function syncCampIntCacheForAccount() {
  return Promise.resolve();
}

// Function to check current account status and update UI accordingly
function checkCurrentAccountStatus() {
  if (window.__vwoImpSwitching) return;

  fetch('/login')
    .then(response => {
      if (!response.ok) {
        throw new Error('Network response was not ok');
      }
      return response.json();
    })
    .then(data => {
      if (window.__vwoImpSwitching) return;

      const apiAccountId = data.accountId;
      
      if (!apiAccountId) {
        console.error("No accountId found in API response");
        return;
      }

      safeStorageAccess(() => {
        chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
          if (chrome.runtime.lastError) {
            console.warn('Chrome storage error:', chrome.runtime.lastError);
            return;
          }
          
          if (result.currentAccountId !== apiAccountId) {
            chrome.storage.local.set({ currentAccountId: apiAccountId }, function() {
              if (chrome.runtime.lastError) {
                console.warn('Chrome storage error:', chrome.runtime.lastError);
                return;
              }

              syncCampIntCacheForAccount(apiAccountId);
              VWoImpLoginData.currentAccountId = apiAccountId;
              changeColorOfheader(apiAccountId);
              showImpersonateStatus();
              updateImpersonateButtonsVisibility();
            });
          } else {
            syncCampIntCacheForAccount(apiAccountId);
            VWoImpLoginData.currentAccountId = apiAccountId;
            changeColorOfheader(apiAccountId);
            showImpersonateStatus();
            updateImpersonateButtonsVisibility();
          }
        });
      });
    })
    .catch(error => {
      console.error('Error fetching account data:', error);
    });
}

// Function to update account settings when switching accounts
function updateAccountSettings(accountId) {
  syncCampIntCacheForAccount(accountId);
  safeStorageAccess(() => {
    chrome.storage.local.set({ currentAccountId: accountId }, function() {
      if (chrome.runtime.lastError) {
        console.warn('Chrome storage error:', chrome.runtime.lastError);
        return;
      }
      // Verify the update
      chrome.storage.local.get(['currentAccountId'], function(result) {
        if (chrome.runtime.lastError) {
          console.warn('Chrome storage error:', chrome.runtime.lastError);
          return;
        }
      });
    });
  });
}

// Function to initialize the extension
function whenAppShellReady(callback) {
  const ready = () =>
    !!(document.querySelector('#main-page') ||
      document.querySelector('.header-main') ||
      document.querySelector('[class*="dashboard"]'));

  if (ready()) {
    callback();
    return;
  }

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    clearTimeout(fallback);
    callback();
  };

  const observer = new MutationObserver(() => {
    if (ready()) finish();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const fallback = setTimeout(finish, 6000);
}

function initializeUI() {
  safeStorageAccess(() => {
    chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
      if (chrome.runtime.lastError) {
        console.warn('Chrome storage error:', chrome.runtime.lastError);
        return;
      }
      
      // Make sure we have the values in VWoImpLoginData for backward compatibility
      if (result.defaultAccountId) VWoImpLoginData.defaultAccountId = result.defaultAccountId;
      if (result.originalAccountId) VWoImpLoginData.originalAccountId = result.originalAccountId;
      if (result.currentAccountId) VWoImpLoginData.currentAccountId = result.currentAccountId;
            
      // Create style for hiding elements
      const style = document.createElement('style');
      style.textContent = `
        .hide {
          display: none !important;
        }
      `;
      document.head.appendChild(style);
      
      // Create impersonate button only once - this function checks internally for duplicates
      createImpersonateButton();

      // Wait for app shell so we do not poke /login during LOADING WINGIFY
      whenAppShellReady(() => {
        window.__vwoImpSwitching = false;
        const dock = document.getElementById('floatingButtonContainer');
        if (dock) dock.style.visibility = '';
        checkCurrentAccountStatus();
      });
    });
  });
}

// Initialize the extension when loaded
initializeUI();

// Initialize modal on script load
initializeModal();

// Call the check on page load
// checkCurrentAccountStatus(); // This is now called by initializeUI

// Auto-refresh testapp / visualwebsiteoptimizer URLs every 15 minutes.
// Background tab → refresh immediately.
// Visible tab → ask; if no response for 30s, refresh automatically.
let testappRefreshInterval = null;
let refreshPromptTimer = null;

function dismissRefreshPrompt() {
  if (refreshPromptTimer) {
    clearInterval(refreshPromptTimer);
    refreshPromptTimer = null;
  }
  const el = document.getElementById('vwo-refresh-prompt');
  if (el) el.remove();
}

function showRefreshPrompt() {
  if (document.getElementById('vwo-refresh-prompt')) return;

  let remaining = 30;
  const banner = document.createElement('div');
  banner.id = 'vwo-refresh-prompt';
  banner.style.cssText = [
    'position:fixed',
    'top:16px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483646',
    'display:flex',
    'align-items:center',
    'gap:12px',
    'padding:12px 16px',
    'background:#1e1e2e',
    'color:#cdd6f4',
    'border-radius:10px',
    'box-shadow:0 8px 28px rgba(0,0,0,.28)',
    'font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif'
  ].join(';');

  const text = document.createElement('span');
  text.textContent = 'Page refresh due. Refreshing in 30s…';

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = 'Refresh now';
  refreshBtn.style.cssText = 'border:none;border-radius:6px;padding:7px 12px;background:#2196F3;color:#fff;font-weight:600;cursor:pointer';

  const laterBtn = document.createElement('button');
  laterBtn.textContent = 'Later';
  laterBtn.style.cssText = 'border:1px solid #555;border-radius:6px;padding:7px 12px;background:transparent;color:#cdd6f4;cursor:pointer';

  refreshBtn.addEventListener('click', () => {
    dismissRefreshPrompt();
    location.reload();
  });
  laterBtn.addEventListener('click', () => {
    dismissRefreshPrompt();
  });

  banner.appendChild(text);
  banner.appendChild(refreshBtn);
  banner.appendChild(laterBtn);
  document.documentElement.appendChild(banner);

  refreshPromptTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      dismissRefreshPrompt();
      location.reload();
      return;
    }
    text.textContent = `Page refresh due. Refreshing in ${remaining}s…`;
  }, 1000);
}

function refreshPageIfAllowed() {
  if (document.visibilityState === 'visible') {
    showRefreshPrompt();
    return;
  }
  location.reload();
}

function syncTestappRefresh() {
  const href = window.location.href;
  const shouldRefresh = href.includes('testapp') || href.includes('visualwebsiteoptimizer');
  if (shouldRefresh && !testappRefreshInterval) {
    testappRefreshInterval = setInterval(refreshPageIfAllowed, 15 * 60 * 1000);
  } else if (!shouldRefresh && testappRefreshInterval) {
    clearInterval(testappRefreshInterval);
    testappRefreshInterval = null;
  }
  // Expose on window so it's visible from the page console
  window.vwoTestappRefreshInterval = testappRefreshInterval;
}

syncTestappRefresh();

// Set up event listener for URL changes with improved handling for account switching
let lastUrl = window.location.href;
let urlChangeTimer = null;

const urlChangeObserver = new MutationObserver(() => {
  if (lastUrl === window.location.href) return;

  lastUrl = window.location.href;
  syncTestappRefresh();

  // If navigating to an access URL, this could be an account switch
  const isAccountSwitch = lastUrl.includes('/access') ||
    /[?&#]accountId=\d+/.test(lastUrl);

  clearTimeout(urlChangeTimer);

  if (isAccountSwitch) {
    const accountIdMatch = lastUrl.match(/accountId=([0-9]+)/);
    if (accountIdMatch && accountIdMatch[1]) {
      updateAccountSettings(accountIdMatch[1]);
    }
    window.__vwoImpSwitching = true;
    // Wait for SPA redirect to settle, then update UI once
    urlChangeTimer = setTimeout(() => {
      window.__vwoImpSwitching = false;
      checkCurrentAccountStatus();
    }, 1200);
  } else if (!window.__vwoImpSwitching) {
    urlChangeTimer = setTimeout(() => {
      showImpersonateStatus();
      updateImpersonateButtonsVisibility();
    }, 400);
  }
});

// Start observing for URL changes
urlChangeObserver.observe(document, { subtree: true, childList: true });

// Function to change the color of the XPath element
let headerColorObserver = null;
function changeColorOfheader(accountId) {
  // Get the account IDs from storage
  chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
    const defaultAccountId = result.defaultAccountId;
    const originalAccountId = result.originalAccountId;
    const currentAccountId = accountId || result.currentAccountId;
    
    // Convert all account IDs to strings for proper comparison
    const currentId = String(currentAccountId || '');
    const defaultId = String(defaultAccountId || '');
    const originalId = String(originalAccountId || '');
    
    // Check if we're actually impersonating another account
    const isImpersonating = currentId && 
                           currentId !== defaultId && 
                           currentId !== originalId &&
                           defaultId !== "undefined" && 
                           originalId !== "undefined" &&
                           currentId !== "undefined" &&
                           defaultId !== "" &&
                           originalId !== "";

    function applyHeaderColor() {
      const header = document.querySelector("#main-page .header-main");
      if (!header) return false;
      if (isImpersonating) {
        header.style.backgroundColor = '#eeeff1';
      } else {
        header.style.removeProperty('background-color');
      }
      return true;
    }

    if (applyHeaderColor()) return;

    // Avoid stacking observers across repeated status checks
    if (headerColorObserver) {
      headerColorObserver.disconnect();
      headerColorObserver = null;
    }

    headerColorObserver = new MutationObserver(function () {
      if (applyHeaderColor()) {
        headerColorObserver.disconnect();
        headerColorObserver = null;
      }
    });
    headerColorObserver.observe(document.body, { childList: true, subtree: true });
  });
}

// Function to show the impersonation status
function showImpersonateStatus() {
  if (window.__vwoImpSwitching) return;

  chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
    fetch('/login')
      .then(response => response.json())
      .then(data => {
        if (window.__vwoImpSwitching) return;

        const apiAccountId = String(data.accountId || '');
        const defaultId = String(result.defaultAccountId || '');
        const originalId = String(result.originalAccountId || '');

        const matchesDefault = apiAccountId === defaultId && defaultId !== '';
        const matchesOriginal = apiAccountId === originalId && originalId !== '';

        // Apply visibility once from the latest account — do not hide-then-show
        if (!matchesDefault && !matchesOriginal) {
          const nameElement = document.querySelector('.impersonated-account-name');
          if (nameElement && data.currentAccount) {
            nameElement.innerText = data.currentAccount.name || 'Unknown Account';
          }
          showImpersonationElements();
        } else {
          hideImpersonationElements();
        }

        changeColorOfheader(apiAccountId);
      })
      .catch(err => console.error('Error fetching account details:', err));
  });
}

// Inject HTML for the side dock
const floatingButtonHTML = `
<div id="floatingButtonContainer">
  <div id="vwoImpSideDock">
    <div id="vwoImpTabHandle" title="VWO Impersonate — click to expand">
      <span id="vwoImpTabDot"></span>
      <span id="vwoImpTabLabel">VWO</span>
    </div>
    <div id="vwoImpPanel">
      <button id="floatingButton">Debugger (⌘⇧E)</button>
      <div class="vwo-dock-quick-nav" id="vwoDockQuickNav">
        <div class="vwo-dock-quick-title">Quick links</div>
        <button type="button" class="vwo-dock-quick-btn" data-quick="1" id="vwoQuickIntegrations" title="Open Integrations (1 or ⌥1)">
          <span class="vwo-dock-num">1</span>
          <span>Integrations</span>
        </button>
        <button type="button" class="vwo-dock-quick-btn" data-quick="2" id="vwoQuickExperimentation" title="Open Web Experimentation (2 or ⌥2)">
          <span class="vwo-dock-num">2</span>
          <span>Experimentation</span>
        </button>
        <button type="button" class="vwo-dock-quick-btn" data-quick="3" id="vwoQuickClearCaches" title="Clear VWO/Wingify caches, cookies, and site data, then hard-reload (3 or ⌥3)">
          <span class="vwo-dock-num">3</span>
          <span>Clear caches</span>
        </button>
      </div>
      <div id="floatingImpersonatedDisplay" class="floatingImpersonatedDisplayBar hide">
        <p>Impersonated</p>
      </div>
    </div>
  </div>
</div>
`;

document.body.insertAdjacentHTML('beforeend', floatingButtonHTML);
const vwoDockContainer = document.getElementById('floatingButtonContainer');
if (vwoDockContainer) vwoDockContainer.style.visibility = 'hidden';

function applyDockSide(side) {
  const container = document.getElementById('floatingButtonContainer');
  if (!container) return;
  const isLeft = String(side || '').toLowerCase() === 'left';
  container.classList.toggle('vwo-dock-left', isLeft);
}

// Vertical drag for the side dock
(function initDockDrag() {
  const container = document.getElementById('floatingButtonContainer');
  const handle    = document.getElementById('vwoImpTabHandle');
  if (!container || !handle) return;

  // Restore saved vertical + side position
  safeStorageAccess(() => {
    chrome.storage.local.get(['vwoDockTopPct', 'vwoDockSide'], function (r) {
      if (r.vwoDockTopPct !== undefined) {
        container.style.top = r.vwoDockTopPct + '%';
      }
      applyDockSide(r.vwoDockSide || 'right');
    });
  });

  // Live-update when popup settings change side
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.vwoDockSide) return;
      applyDockSide(changes.vwoDockSide.newValue || 'right');
    });
  } catch (_) {}

  let startY = 0;
  let startTop = 0;
  let dragged = false;

  handle.addEventListener('mousedown', function (e) {
    // Only drag on left-button, ignore if a click on the panel is intended
    if (e.button !== 0) return;
    startY   = e.clientY;
    startTop = container.getBoundingClientRect().top;
    dragged  = false;

    container.classList.add('vwo-dragging');
    handle.classList.add('vwo-grabbing');

    function onMouseMove(e) {
      const delta = e.clientY - startY;
      if (Math.abs(delta) > 3) dragged = true;
      const newTop = Math.min(
        window.innerHeight - container.offsetHeight,
        Math.max(0, startTop + delta)
      );
      container.style.top = newTop + 'px';
    }

    function onMouseUp() {
      container.classList.remove('vwo-dragging');
      handle.classList.remove('vwo-grabbing');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup',   onMouseUp);

      if (dragged) {
        // Convert px position to % so it survives viewport resize
        const topPct = (container.getBoundingClientRect().top / window.innerHeight) * 100;
        container.style.top = topPct + '%';
        safeStorageAccess(() => {
          chrome.storage.local.set({ vwoDockTopPct: topPct });
        });
      }
    }

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup',   onMouseUp);
  });

  // Toggle panel on click; suppress toggle after a drag reposition
  handle.addEventListener('click', function (e) {
    if (dragged) {
      e.stopImmediatePropagation();
      dragged = false;
      return;
    }
    document.getElementById('vwoImpSideDock').classList.toggle('vwo-open');
  }, true);

  // Close panel when clicking outside the dock
  document.addEventListener('click', function (e) {
    const dock = document.getElementById('vwoImpSideDock');
    if (!dock || !dock.classList.contains('vwo-open')) return;
    if (dock.contains(e.target)) return;
    dock.classList.remove('vwo-open');
  });
})();

// Inject CSS for the side dock
const floatingButtonCSS = `
#floatingButtonContainer {
  position: fixed;
  right: 0;
  left: auto;
  top: 50%;
  z-index: 2147483646;
  pointer-events: none;
  transition: top 0.1s ease;
}

#floatingButtonContainer.vwo-dock-left {
  left: 0;
  right: auto;
}

#floatingButtonContainer.vwo-dragging {
  transition: none;
}

#vwoImpTabHandle {
  cursor: grab;
}

#vwoImpTabHandle.vwo-grabbing {
  cursor: grabbing;
}

#vwoImpSideDock {
  display: flex;
  flex-direction: row-reverse;
  align-items: center;
  /* Only the tab / open panel should capture clicks — not the closed panel's layout box */
  pointer-events: none;
  position: relative;
}

#floatingButtonContainer.vwo-dock-left #vwoImpSideDock {
  flex-direction: row;
}

#vwoImpTabHandle {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: #4429A2;
  color: #fff;
  padding: 14px 7px;
  font-size: 11px;
  font-weight: bold;
  letter-spacing: 0.5px;
  border-radius: 8px 0 0 8px;
  box-shadow: -2px 0 8px rgba(0, 0, 0, 0.2);
  user-select: none;
  pointer-events: auto;
  position: relative;
  z-index: 2;
}

#floatingButtonContainer.vwo-dock-left #vwoImpTabHandle {
  border-radius: 0 8px 8px 0;
  box-shadow: 2px 0 8px rgba(0, 0, 0, 0.2);
}

#vwoImpTabLabel {
  writing-mode: vertical-rl;
  text-orientation: mixed;
}

#floatingButtonContainer.vwo-dock-left #vwoImpTabLabel {
  writing-mode: vertical-lr;
}

#vwoImpTabDot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9e9e9e;
  flex-shrink: 0;
}

#vwoImpSideDock.vwo-impersonating #vwoImpTabDot {
  background: #f44336;
  box-shadow: 0 0 6px #f44336;
}

#vwoImpPanel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  background: rgba(55, 33, 131, 0.97);
  border-radius: 8px 0 0 8px;
  box-shadow: -4px 0 16px rgba(0, 0, 0, 0.25);
  /* Keep out of document flow so a closed panel does not block page clicks */
  position: absolute;
  right: 100%;
  left: auto;
  top: 50%;
  transform: translate(12px, -50%);
  opacity: 0;
  visibility: hidden;
  transition: transform 0.2s ease, opacity 0.2s ease, visibility 0.2s;
  pointer-events: none;
  min-width: 170px;
}

#floatingButtonContainer.vwo-dock-left #vwoImpPanel {
  left: 100%;
  right: auto;
  border-radius: 0 8px 8px 0;
  box-shadow: 4px 0 16px rgba(0, 0, 0, 0.25);
  transform: translate(-12px, -50%);
}

#vwoImpSideDock.vwo-open #vwoImpPanel {
  transform: translate(0, -50%);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

#floatingButtonContainer.vwo-dock-left #vwoImpSideDock.vwo-open #vwoImpPanel {
  transform: translate(0, -50%);
}

#floatingButton,
#vwoExitImpersonateBtn,
#vwoDefaultImpersonateBtn {
  width: 100%;
  box-sizing: border-box;
  border: none;
  border-radius: 4px;
  padding: 8px 10px;
  cursor: pointer;
  font-size: 12px;
  font-weight: bold;
  margin: 0;
  text-align: center;
}

#floatingButton {
  background-color: #007bff;
  color: #fff;
}

#floatingButton:hover {
  background-color: #0056b3;
}

.vwo-dock-quick-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}

.vwo-dock-quick-title {
  color: rgba(255,255,255,0.65);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  padding: 0 2px;
}

.vwo-dock-quick-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid rgba(255,255,255,0.18);
  border-radius: 4px;
  padding: 7px 8px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  margin: 0;
  text-align: left;
  background: rgba(255,255,255,0.08);
  color: #fff;
}

.vwo-dock-quick-btn:hover {
  background: rgba(255,255,255,0.16);
}

.vwo-dock-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 4px;
  background: #fff;
  color: #372183;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}

#vwoExitImpersonateBtn {
  background-color: #f44336;
  color: white;
}

#vwoExitImpersonateBtn:hover {
  background-color: #d32f2f;
}

#vwoDefaultImpersonateBtn {
  background-color: #4CAF50;
  color: white;
}

#vwoDefaultImpersonateBtn:hover {
  background-color: #388e3c;
}

#floatingImpersonatedDisplay {
  background: #fff;
  color: #d32f2f;
  font-weight: bold;
  border-radius: 4px;
  text-align: center;
  padding: 6px 8px;
  border: 1px solid #ffcdd2;
}

#floatingImpersonatedDisplay p {
  margin: 0;
  padding: 0;
  font-size: 13px;
}

.floatingImpersonatedDisplayBar.hide {
  display: none;
}
`;

const styleTag = document.createElement('style');
styleTag.textContent = floatingButtonCSS;
document.head.appendChild(styleTag);

// Function to open the modal
// Read clipboard once and auto-fill account ID input if a valid ID is found.
// Called every time the modal opens — no background polling.
async function readClipboardOnce() {
  const input = document.getElementById('accountIdInput');
  if (!input) return;
  try {
    const permission = await navigator.permissions.query({ name: 'clipboard-read' });
    if (permission.state === 'granted') {
      const text = await navigator.clipboard.readText();
      if (text) {
        const clean = text.replace(/,/g, '').replace(/\s/g, '');
        const match = clean.match(/\d{6,9}/);
        if (match) input.value = match[0];
      }
    }
  } catch (err) {
    // Clipboard API unavailable — silently ignore
  }
}

const VWO_DATA_REGION_DETAILS = {
  US: { code: 'US', niceName: 'US', location: 'Northern Virginia, United States' },
  EU01: { code: 'EU01', niceName: 'EU', location: 'Belgium, European Union' },
  AS01: { code: 'AS01', niceName: 'India', location: 'Mumbai, India' },
  AU01: { code: 'AU01', niceName: 'Australia', location: 'Sydney, Australia' }
};

function formatDataCenterLabel(dataLocation) {
  const code = String(dataLocation || '').trim().toUpperCase();
  if (!code) return '—';
  const details = VWO_DATA_REGION_DETAILS[code];
  if (!details) return code;
  return `${details.niceName} (${details.code}) · ${details.location}`;
}

function openModal() {
  const modal = document.getElementById('vwoImpersonateDebugger');
  if (modal) {
    modal.style.display = 'block';
    document.body.style.overflow = 'hidden';
  }

  // Do not autofocus account ID — that steals 1/2/3 dock shortcuts.
  // Click the field (or Tab to it) when typing an ID; shortcuts stay available otherwise.

  readClipboardOnce();

  // Update account details but ensure impersonation UI is NOT updated
  // Skip updating UI and use a separate fetch to get data for the modal only
  fetch('/login')
    .then(response => {
      if (!response.ok) {
        throw new Error('Network response was not ok');
      }
      return response.json();
    })
    .then(data => {
      // Just update the modal data fields without touching impersonation UI
      const account = data.currentAccount || {};
      const timeZone = account.timezone;
      const timezoneOffset = account.timezoneOffset;
      const utcTime = VWoImpLoginData.convertToUTC(timeZone, timezoneOffset);
      
      // Only update UI elements in the modal
      const dataCenterEl = document.getElementById('dataCenter');
      const timezoneEl = document.getElementById('timezone');
      const utcTimeEl = document.getElementById('utcTime');

      if (dataCenterEl) {
        dataCenterEl.innerText = formatDataCenterLabel(account.dataLocation);
        dataCenterEl.title = account.dataLocation || '';
      }
      if (timezoneEl) timezoneEl.innerText = `${timeZone} (${timezoneOffset})`;
      if (utcTimeEl) utcTimeEl.innerText = utcTime;

      // Update feature data without affecting impersonation UI
      VWoImpLoginData.featureData = VWoImpLoginData.filterProperties(account);
      
      // Initialize features for search functionality
      VWoImpLoginData.checkFeature();
    })
    .catch(error => {
      console.error('Error fetching account data for modal:', error);
    });
}

// Function to initialize the modal UI
function initializeModal() {
  const modalHTML = `<div id="vwoImpersonateDebugger" class="vwo-modal">
    <div class="vwo-modal-body">
      <div class="vwo-modal-header">
        <div class="vwo-modal-title">
          <span class="vwo-modal-icon">🔧</span>
          <span>VWO Impersonate Debugger</span>
        </div>
        <button class="vwo-close" title="Close (Esc)">&times;</button>
      </div>
      <div class="vwo-tabs">
        <button class="vwo-tablink active" data-tab="debugger">Debugger</button>
        <button class="vwo-tablink" data-tab="login-response">/login Response</button>
        <button class="vwo-tablink" data-tab="account-verify">IP &amp; Timezone</button>
        <button class="vwo-tablink" data-tab="campaign-integrations">Campaigns &amp; Integrations</button>
        <button class="vwo-tablink" data-tab="list-attributes">List Attributes</button>
        <button class="vwo-tablink" data-tab="converter">Timezone Converter</button>
        <button class="vwo-tablink" data-tab="grant-access">Grant Access</button>
      </div>
      <div class="vwo-modal-content">

        <!-- Debugger Tab -->
        <div id="debugger-tab" class="vwo-tab-content active">
          <div class="vwo-two-col">
            <div class="vwo-panel">
              <div class="vwo-panel-title">Account Details</div>
              <div class="vwo-info-row"><span class="vwo-label">Data Center</span><span id="dataCenter" class="vwo-value">—</span></div>
              <div class="vwo-info-row"><span class="vwo-label">Timezone</span><span id="timezone" class="vwo-value">—</span></div>
              <div class="vwo-info-row"><span class="vwo-label">UTC Time</span><span id="utcTime" class="vwo-value">—</span></div>
              <div class="vwo-panel-title" style="margin-top:16px">Feature Flags</div>
              <div class="vwo-search-wrap" id="vwoFeatureWrap">
                <input type="text" id="searchInput" placeholder="🔍  Search features…" class="vwo-input" autocomplete="off">
                <div class="vwo-dropdown-panel" id="vwoFeatureDropdown">
                  <ul id="vwoFeatureList" role="listbox"></ul>
                </div>
              </div>
              <div id="selected-value" class="vwo-selected-value"></div>
            </div>
            <div class="vwo-panel">
              <div class="vwo-panel-title">Quick Navigation</div>
              <form id="accountIdForm" class="vwo-form">
                <label class="vwo-label">Impersonate Account</label>
                <div class="vwo-input-row">
                  <input type="text" id="accountIdInput" placeholder="VWO Account ID" class="vwo-input" maxlength="9">
                  <button id="submitButton" class="vwo-btn vwo-btn-green">Go</button>
                </div>
              </form>
              <form id="campaignIdForm" class="vwo-form">
                <label class="vwo-label">Switch Campaign</label>
                <div class="vwo-input-row">
                  <input type="text" id="campaignIdInput" placeholder="Campaign ID" class="vwo-input">
                  <button id="campaignSubmitButton" class="vwo-btn vwo-btn-green">Go</button>
                </div>
              </form>
              <div class="vwo-form">
                <label class="vwo-label">Open Testapp / V2 Admin</label>
                <div class="vwo-input-row">
                  <input type="number" id="testappTaNoInput" placeholder="TA No. (e.g. 8)" class="vwo-input" min="1">
                  <button type="button" id="openTestappButton" class="vwo-btn vwo-btn-blue">Testapp</button>
                  <button type="button" id="openV2AdminButton" class="vwo-btn vwo-btn-outline">V2 Admin</button>
                </div>
              </div>
              <p id="errorMessage" class="vwo-error-msg"></p>
            </div>
          </div>
          <div class="vwo-modal-footer">
            <button id="backButton" class="vwo-btn vwo-btn-red">Exit Impersonate</button>
          </div>
        </div>

        <!-- /login Response Tab -->
        <div id="login-response-tab" class="vwo-tab-content">
          <div class="vwo-login-toolbar">
            <button id="vwoRefreshLogin" class="vwo-btn vwo-btn-blue">↻ Refresh</button>
            <button id="vwoCopyLogin" class="vwo-btn vwo-btn-outline">Copy JSON</button>
            <input type="text" id="vwoLoginSearch" class="vwo-input vwo-login-search" placeholder="🔍  Search response…" autocomplete="off">
            <span id="vwoLoginSearchCount" class="vwo-login-search-count"></span>
            <span id="vwoLoginFetchTime" class="vwo-fetch-time"></span>
          </div>
          <pre id="vwoLoginResponse" class="vwo-json-viewer">Loading…</pre>
        </div>

        <!-- IP & Timezone Verification Tab -->
        <div id="account-verify-tab" class="vwo-tab-content">
          <div class="vwo-form" style="margin-top:0">
            <label class="vwo-label" for="verifyAccountIdInput">Account ID</label>
            <input type="text" id="verifyAccountIdInput" class="vwo-input" placeholder="Account ID" maxlength="9">
          </div>
          <div class="vwo-verify-actions">
            <button type="button" id="vwoRefreshAccountVerify" class="vwo-btn vwo-btn-blue">↻ Fetch</button>
            <button type="button" id="vwoCopyAccountVerify" class="vwo-btn vwo-btn-outline">Copy JSON</button>
            <span id="vwoAccountVerifyFetchTime" class="vwo-fetch-time"></span>
          </div>
          <div id="vwoAccountVerifySummary" class="vwo-verify-summary">
            <div class="vwo-panel-title">Account</div>
            <div class="vwo-info-row"><span class="vwo-label">Name</span><span id="verifyAccountName" class="vwo-value">—</span></div>
            <div class="vwo-info-row"><span class="vwo-label">Account ID</span><span id="verifyAccountId" class="vwo-value">—</span></div>
            <div class="vwo-info-row"><span class="vwo-label">Data Center</span><span id="verifyDataCenter" class="vwo-value">—</span></div>
            <div class="vwo-panel-title" style="margin-top:14px">Timezone</div>
            <div class="vwo-info-row"><span class="vwo-label">Timezone</span><span id="verifyTimezone" class="vwo-value">—</span></div>
            <div class="vwo-info-row"><span class="vwo-label">Offset</span><span id="verifyTimezoneOffset" class="vwo-value">—</span></div>
            <div class="vwo-panel-title" style="margin-top:14px">Excluded IPs <span id="verifyExcludedIpCount" class="vwo-optional"></span></div>
            <ul id="verifyExcludedIps" class="vwo-verify-list"><li class="vwo-ff-empty">No data yet</li></ul>
            <div class="vwo-panel-title" style="margin-top:14px">Excluded IP Ranges <span id="verifyExcludedRangeCount" class="vwo-optional"></span></div>
            <ul id="verifyExcludedRanges" class="vwo-verify-list"><li class="vwo-ff-empty">No data yet</li></ul>
          </div>
          <details class="vwo-grant-advanced" style="margin-top:12px">
            <summary>Raw /account JSON</summary>
            <pre id="vwoAccountVerifyResponse" class="vwo-json-viewer" style="margin-top:8px;max-height:220px">—</pre>
          </details>
        </div>

        <!-- Campaigns & Integrations Tab -->
        <div id="campaign-integrations-tab" class="vwo-tab-content">
          <div class="vwo-verify-actions">
            <button type="button" id="vwoRefreshCampInt" class="vwo-btn vwo-btn-blue">↻ Fetch</button>
            <button type="button" id="vwoCopyCampInt" class="vwo-btn vwo-btn-outline">Copy JSON</button>
            <label class="vwo-ci-toggle"><input type="checkbox" id="vwoCampIntIncludePaused"> Include paused / not started</label>
            <span id="vwoCampIntFetchTime" class="vwo-fetch-time"></span>
          </div>
          <div id="vwoCampIntStatus" class="vwo-ci-status">Open this tab to load data.</div>

          <div class="vwo-panel-title">Account Integrations <span id="vwoAccIntCount" class="vwo-optional"></span></div>
          <div id="vwoAccIntList" class="vwo-ci-box"><div class="vwo-ff-empty">No data yet</div></div>

          <div class="vwo-panel-title" style="margin-top:14px">Integration Usage in Campaigns</div>
          <div id="vwoIntUsageList" class="vwo-ci-box"><div class="vwo-ff-empty">No data yet</div></div>

          <div class="vwo-panel-title" style="margin-top:14px">Running Campaigns <span id="vwoRunningCampCount" class="vwo-optional"></span></div>
          <div class="vwo-ci-table-wrap">
            <table class="vwo-ci-table">
              <thead><tr><th>ID</th><th>Name</th><th>Type</th><th>Status</th><th>Integrations</th></tr></thead>
              <tbody id="vwoRunningCampBody"><tr><td colspan="5" class="vwo-ff-empty">No data yet</td></tr></tbody>
            </table>
          </div>
        </div>

        <!-- List Attributes Tab -->
        <div id="list-attributes-tab" class="vwo-tab-content">
          <div class="vwo-verify-actions">
            <button type="button" id="vwoRefreshListAttr" class="vwo-btn vwo-btn-blue">↻ Fetch</button>
            <button type="button" id="vwoCopyListAttr" class="vwo-btn vwo-btn-outline">Copy JSON</button>
            <label class="vwo-ci-toggle"><input type="checkbox" id="vwoListAttrCurrentOnly" checked> Current workspace only</label>
            <span id="vwoListAttrFetchTime" class="vwo-fetch-time"></span>
          </div>
          <input type="text" id="vwoListAttrSearch" class="vwo-input" placeholder="🔍  Filter by name, ID, or description…" autocomplete="off" style="margin-bottom:10px">
          <div id="vwoListAttrStatus" class="vwo-ci-status">Open this tab to load data.</div>

          <div class="vwo-panel-title">Test Value</div>
          <div class="vwo-la-test">
            <select id="vwoListAttrTestList" class="vwo-input"><option value="">Fetch lists first</option></select>
            <input type="text" id="vwoListAttrTestKey" class="vwo-input" placeholder="List key override (optional)" autocomplete="off">
            <input type="text" id="vwoListAttrTestValue" class="vwo-input" placeholder="Value to test (attr)" autocomplete="off">
            <button type="button" id="vwoListAttrTestBtn" class="vwo-btn vwo-btn-blue">Test</button>
          </div>
          <div id="vwoListAttrTestVerdict" class="vwo-la-verdict">Pick a list, enter a value, and click Test.</div>
          <details class="vwo-grant-advanced vwo-la-test-details">
            <summary>Response</summary>
            <pre id="vwoListAttrTestResult" class="vwo-la-test-result">—</pre>
          </details>

          <div class="vwo-panel-title" style="margin-top:14px">Lists <span id="vwoListAttrCount" class="vwo-optional"></span></div>
          <div class="vwo-ci-table-wrap vwo-la-table-wrap">
            <table class="vwo-ci-table">
              <thead id="vwoListAttrHead"></thead>
              <tbody id="vwoListAttrBody"><tr><td class="vwo-ff-empty">No data yet</td></tr></tbody>
            </table>
          </div>
          <details class="vwo-grant-advanced" style="margin-top:12px">
            <summary>Raw /account/listAttribute JSON</summary>
            <pre id="vwoListAttrRaw" class="vwo-json-viewer" style="margin-top:8px;max-height:220px">—</pre>
          </details>
          <details class="vwo-grant-advanced">
            <summary>Usage</summary>
            <div id="vwoListAttrUsage" class="vwo-ci-box"><div class="vwo-ff-empty">No data yet</div></div>
          </details>
        </div>

        <!-- Timezone Converter Tab -->
        <div id="converter-tab" class="vwo-tab-content">
          <div class="vwo-converter">
            <div class="vwo-panel-title">Timezone → UTC Converter</div>
            <div class="vwo-form">
              <label class="vwo-label">Timezone</label>
              <select id="timezoneSelect" class="vwo-input">
                <option value="-12">Baker Island (−12:00)</option>
                <option value="-11">Samoa (−11:00)</option>
                <option value="-10">Hawaii (−10:00)</option>
                <option value="-9">Alaska (−9:00)</option>
                <option value="-8">Pacific Time (−8:00)</option>
                <option value="-7">Mountain Time (−7:00)</option>
                <option value="-6">Central Time (−6:00)</option>
                <option value="-5">Eastern Time (−5:00)</option>
                <option value="-4">Atlantic Time (−4:00)</option>
                <option value="-3">Brazil (−3:00)</option>
                <option value="-2">South Georgia (−2:00)</option>
                <option value="-1">Cape Verde (−1:00)</option>
                <option value="0">UTC (0:00)</option>
                <option value="1">Berlin (+1:00)</option>
                <option value="2">Cairo (+2:00)</option>
                <option value="3">Moscow (+3:00)</option>
                <option value="4">Dubai (+4:00)</option>
                <option value="5">Pakistan (+5:00)</option>
                <option value="5.5">India (+5:30)</option>
                <option value="5.75">Nepal (+5:45)</option>
                <option value="6">Bangladesh (+6:00)</option>
                <option value="6.5">Myanmar (+6:30)</option>
                <option value="7">Bangkok (+7:00)</option>
                <option value="8">China (+8:00)</option>
                <option value="9">Tokyo (+9:00)</option>
                <option value="10">Sydney (+10:00)</option>
                <option value="11">Solomon Islands (+11:00)</option>
                <option value="12">New Zealand (+12:00)</option>
                <option value="14">Line Islands (+14:00)</option>
              </select>
            </div>
            <div class="vwo-form">
              <label class="vwo-label">From Date</label>
              <input type="date" id="fromDate" class="vwo-input">
            </div>
            <div class="vwo-form">
              <label class="vwo-label">To Date</label>
              <input type="date" id="toDate" class="vwo-input">
            </div>
            <button id="convertBtn" class="vwo-btn vwo-btn-green" style="width:100%">Convert</button>
            <div class="vwo-converter-result">
              <div id="utcFromTime" class="vwo-result-row">UTC From: <strong>—</strong></div>
              <div id="utcToTime" class="vwo-result-row">UTC To: <strong>—</strong></div>
            </div>
            <div id="luxonStatus" style="display:none;color:#f44336;text-align:center;margin-top:8px">Error during conversion. Please try again.</div>
          </div>
        </div>

        <!-- Grant Access Tab -->
        <div id="grant-access-tab" class="vwo-tab-content">
          <div class="vwo-grant-panel">
            <div id="vwoGrantLoginGate" class="vwo-grant-login-gate" style="display:none">
              <div class="vwo-grant-note">
                You need to be logged into the VWO admin panel before granting impersonation permission.
              </div>
              <div class="vwo-grant-actions">
                <button type="button" id="vwoOpenAdminLogin" class="vwo-btn vwo-btn-blue">Login to Admin</button>
                <button type="button" id="vwoRefreshGrantSession" class="vwo-btn vwo-btn-outline">I've logged in — Refresh</button>
              </div>
              <div id="vwoGrantSessionStatus" class="vwo-grant-session">Checking admin session…</div>
            </div>

            <div id="vwoGrantFormWrap" style="display:none">
              <div id="vwoGrantLoggedInStatus" class="vwo-grant-session ok">Admin session active</div>
              <form id="grantAccessForm" class="vwo-form vwo-grant-form">
                <div class="vwo-form">
                  <label class="vwo-label" for="grantImpersonatorEmail">Impersonator Email ID</label>
                  <input type="email" id="grantImpersonatorEmail" class="vwo-input" value="palash.soni@wingify.com" placeholder="palash.soni@wingify.com" required>
                </div>
                <div class="vwo-form">
                  <label class="vwo-label" for="grantAccountId">Account ID</label>
                  <input type="text" id="grantAccountId" class="vwo-input" placeholder="Target account ID" maxlength="9" required>
                </div>
                <div class="vwo-form">
                  <label class="vwo-label" for="grantUserId">User ID <span class="vwo-optional">(optional)</span></label>
                  <input type="text" id="grantUserId" class="vwo-input" placeholder="Leave blank if unknown">
                </div>
                <div class="vwo-form">
                  <label class="vwo-label" for="grantPermissionId">Permission ID</label>
                  <select id="grantPermissionId" class="vwo-input" required>
                    <option value="0">Browse</option>
                  </select>
                </div>
                <div class="vwo-form">
                  <label class="vwo-label">Reason</label>
                  <div class="vwo-reason-radios" role="radiogroup" aria-label="Grant reason">
                    <label class="vwo-checkbox-label" for="grantReasonMigration">
                      <input type="radio" name="grantReasonOption" id="grantReasonMigration" value="Migration Check" checked>
                      <span>Migration Check</span>
                    </label>
                    <label class="vwo-checkbox-label" for="grantReasonOther">
                      <input type="radio" name="grantReasonOption" id="grantReasonOther" value="other">
                      <span>Other</span>
                    </label>
                  </div>
                  <input type="text" id="grantReasonDetails" class="vwo-input" placeholder="Optional details (e.g. account notes)" autocomplete="off">
                  <input type="text" id="grantReason" class="vwo-input" placeholder="e.g. QF-20123" style="display:none" autocomplete="off">
                </div>
                <div class="vwo-form vwo-grant-impersonate-opt">
                  <label class="vwo-checkbox-label" for="grantAlsoImpersonate">
                    <input type="checkbox" id="grantAlsoImpersonate">
                    <span>Also impersonate this account after granting</span>
                  </label>
                  <p class="vwo-grant-impersonate-hint">Opens /access for this Account ID on success.</p>
                </div>
                <button type="submit" id="grantAccessBtn" class="vwo-btn vwo-btn-green" style="width:100%">Grant Permission</button>
              </form>
              <p id="grantAccessError" class="vwo-error-msg"></p>
              <pre id="grantAccessResult" class="vwo-json-viewer vwo-grant-result" style="display:none"></pre>
            </div>
          </div>
        </div>

      </div>
      <div class="vwo-modal-credit">Developed with ❤️ at <strong>Wingify / VWO</strong></div>
    </div>
  </div>`;

  document.body.insertAdjacentHTML('beforeend', modalHTML);

  const modalCSS = `
    /* Overlay */
    .vwo-modal {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 2147483640;
      background: rgba(15,15,25,0.55);
      backdrop-filter: blur(3px);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color-scheme: light;
      color: #333;
    }

    /* Dialog box */
    .vwo-modal-body {
      background: #fff;
      border-radius: 12px;
      width: 980px;
      max-width: calc(100vw - 32px);
      max-height: 88vh;
      position: fixed;
      left: 50%;
      top: 50%;
      transform: translate(-50%, -50%);
      display: flex;
      flex-direction: column;
      box-shadow: 0 24px 64px rgba(0,0,0,0.28);
      overflow: hidden;
      color-scheme: light;
    }

    /* Header */
    .vwo-modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 20px;
      background: linear-gradient(135deg, #372183, #5130C1);
      color: #fff;
      flex-shrink: 0;
    }
    .vwo-modal-title {
      font-size: 15px;
      font-weight: 700;
      letter-spacing: 0.3px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .vwo-modal-icon { font-size: 18px; }
    .vwo-close {
      background: rgba(255,255,255,0.15);
      border: none;
      color: #fff;
      font-size: 20px;
      line-height: 1;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .vwo-close:hover { background: rgba(255,255,255,0.28); }

    /* Tabs */
    .vwo-tabs {
      display: flex;
      background: #f6f6f8;
      border-bottom: 1px solid #e0e0e8;
      flex-shrink: 0;
      overflow-x: auto;
    }
    .vwo-tablink {
      flex: 1 0 auto;
      white-space: nowrap;
      background: none;
      border: none;
      border-bottom: 3px solid transparent;
      padding: 10px 16px;
      font-size: 13px;
      font-weight: 500;
      color: #666;
      cursor: pointer;
      transition: color 0.15s, border-color 0.15s;
    }
    .vwo-tablink:hover { color: #5130C1; background: #E4DFF6; }
    .vwo-tablink.active {
      color: #4429A2;
      font-weight: 700;
      border-bottom-color: #5130C1;
      background: #fff;
    }

    /* Content area */
    .vwo-modal-content {
      overflow-y: auto;
      flex: 1;
    }
    .vwo-tab-content { display: none; padding: 20px; }
    .vwo-tab-content.active { display: block; }

    /* Two-column layout */
    .vwo-two-col {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
    }

    /* Panel */
    .vwo-panel {
      background: #fafafa;
      border: 1px solid #e8e8f0;
      border-radius: 8px;
      padding: 16px;
    }
    .vwo-panel-title {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.7px;
      color: #5130C1;
      margin-bottom: 12px;
    }

    /* Info rows */
    .vwo-info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      padding: 5px 0;
      border-bottom: 1px solid #f0f0f0;
    }
    .vwo-info-row:last-child { border-bottom: none; }
    .vwo-label { color: #888; font-size: 12px; }
    .vwo-value { font-weight: 600; color: #333; text-align: right; }

    /* Inputs — force light theme so OS/browser dark mode cannot restyle them */
    .vwo-modal input.vwo-input,
    .vwo-modal select.vwo-input,
    .vwo-modal textarea.vwo-input,
    .vwo-input {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #d0d0dc;
      border-radius: 6px;
      font-size: 13px;
      box-sizing: border-box;
      outline: none;
      transition: border-color 0.15s;
      background-color: #ffffff !important;
      color: #222222 !important;
      color-scheme: light;
      -webkit-text-fill-color: #222222;
      caret-color: #222222;
    }
    .vwo-input::placeholder {
      color: #999999 !important;
      -webkit-text-fill-color: #999999;
      opacity: 1;
    }
    .vwo-input:focus { border-color: #5130C1; box-shadow: 0 0 0 3px rgba(81, 48, 193, 0.12); }

    /* Input + button row */
    .vwo-input-row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .vwo-input-row .vwo-input { flex: 1; min-width: 0; width: 100%; }

    /* Forms */
    .vwo-form {
      margin-top: 14px;
    }
    .vwo-form .vwo-label {
      display: block;
      margin-bottom: 5px;
      font-weight: 600;
      color: #555;
      font-size: 12px;
    }

    /* Buttons */
    .vwo-btn {
      border: none;
      border-radius: 6px;
      padding: 8px 14px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: opacity 0.15s;
    }
    .vwo-btn:hover { opacity: 0.85; }
    .vwo-btn-green { background: #4CAF50; color: #fff; }
    .vwo-btn-red   { background: #f44336; color: #fff; }
    .vwo-btn-blue  { background: #2196F3; color: #fff; }
    .vwo-btn-outline {
      background: #fff;
      color: #555;
      border: 1px solid #ccc;
    }

    /* Feature search */
    .vwo-search-wrap { position: relative; }
    .vwo-dropdown-panel {
      display: none;
      position: absolute;
      top: 100%;
      left: 0;
      right: 0;
      background: #fff;
      border: 1px solid #d0d0dc;
      border-radius: 0 0 6px 6px;
      box-shadow: 0 8px 20px rgba(0,0,0,0.12);
      z-index: 10;
    }
    .vwo-dropdown-panel.show { display: block; }
    #vwoFeatureList {
      list-style: none;
      margin: 0;
      padding: 4px 0;
      max-height: 200px;
      overflow-y: auto;
    }
    .vwo-ff-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 12px;
      cursor: pointer;
      font-size: 12px;
      gap: 8px;
    }
    .vwo-ff-item:hover,
    .vwo-ff-item.vwo-ff-active {
      background: #F6F5FC;
    }
    .vwo-ff-name {
      flex: 1;
      color: #333;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vwo-ff-badge {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 10px;
      flex-shrink: 0;
      letter-spacing: 0.3px;
    }
    .vwo-ff-on  { background: #e6f4ea; color: #2e7d32; }
    .vwo-ff-off { background: #fce8e6; color: #c62828; }
    .vwo-ff-empty {
      padding: 10px 12px;
      font-size: 12px;
      color: #999;
      text-align: center;
    }
    .vwo-selected-value {
      margin-top: 8px;
      font-size: 13px;
      min-height: 22px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .vwo-ff-result-key {
      color: #333;
      font-weight: 600;
    }

    /* Error */
    .vwo-error-msg {
      color: #f44336;
      font-size: 12px;
      margin-top: 6px;
      min-height: 16px;
    }

    /* Footer */
    .vwo-modal-footer {
      padding: 12px 20px;
      border-top: 1px solid #e8e8f0;
      text-align: right;
      margin-top: 16px;
    }

    /* /login Response Tab */
    .vwo-login-toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .vwo-login-search {
      flex: 1;
      min-width: 160px;
      max-width: 280px;
    }
    .vwo-login-search-count {
      font-size: 11px;
      color: #888;
      white-space: nowrap;
    }
    .vwo-fetch-time {
      font-size: 11px;
      color: #999;
      margin-left: auto;
    }
    .vwo-json-viewer {
      background: #1e1e2e;
      color: #cdd6f4;
      border-radius: 8px;
      padding: 16px;
      font-size: 12px;
      line-height: 1.6;
      max-height: 440px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-all;
      margin: 0;
      font-family: 'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace;
    }
    .vwo-json-viewer mark {
      background: #f9e2af;
      color: #1e1e2e;
      border-radius: 2px;
      padding: 0 1px;
    }
    .vwo-json-viewer mark.vwo-login-match-active {
      background: #fab387;
      outline: 1px solid #fe640b;
    }

    /* Converter */
    .vwo-converter { max-width: 460px; margin: 0 auto; }
    .vwo-converter-result {
      margin-top: 16px;
      background: #F6F5FC;
      border-radius: 8px;
      padding: 12px 16px;
    }
    .vwo-result-row {
      font-size: 13px;
      color: #555;
      padding: 4px 0;
    }
    .vwo-result-row strong { color: #4429A2; }

    .vwo-modal-credit {
      text-align: center;
      font-size: 11px;
      color: #aaa;
      padding: 8px 0 10px;
      border-top: 1px solid #f0f0f0;
      flex-shrink: 0;
    }
    .vwo-modal-credit strong { color: #4429A2; }

    /* Grant Access tab */
    .vwo-grant-panel { padding: 4px 0; }
    .vwo-grant-note {
      background: #fff8e1;
      border-left: 4px solid #ffc107;
      padding: 10px 12px;
      border-radius: 4px;
      font-size: 13px;
      color: #5d4037;
      margin-bottom: 14px;
      line-height: 1.45;
    }
    .vwo-grant-note code { background: rgba(0,0,0,0.06); padding: 1px 4px; border-radius: 3px; font-size: 12px; }
    .vwo-grant-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    .vwo-btn-sm { padding: 6px 12px !important; font-size: 12px !important; width: auto !important; }
    .vwo-grant-advanced { margin-bottom: 12px; font-size: 12px; color: #666; }
    .vwo-grant-advanced summary { cursor: pointer; color: #5130C1; font-weight: 600; }
    .vwo-grant-session {
      font-size: 12px;
      margin-bottom: 14px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #f6f6f8;
      color: #555;
    }
    .vwo-grant-session.ok { background: #e8f5e9; color: #2e7d32; }
    .vwo-grant-session.warn { background: #fff3e0; color: #e65100; }
    .vwo-grant-form { margin-top: 4px; }
    .vwo-optional { color: #999; font-weight: 400; font-size: 11px; }
    .vwo-grant-result { margin-top: 12px; max-height: 180px; }
    .vwo-grant-login-gate .vwo-grant-actions { margin-bottom: 12px; }
    .vwo-grant-login-gate .vwo-btn { width: auto; }
    .vwo-reason-radios {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 6px 0 10px;
    }
    .vwo-grant-impersonate-opt {
      margin-top: 16px;
      padding: 12px 14px;
      background: #F6F5FC;
      border: 1px solid #e4e0f5;
      border-radius: 8px;
    }
    .vwo-checkbox-label {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      font-size: 13px;
      font-weight: 600;
      color: #333;
      cursor: pointer;
      margin: 0;
    }
    .vwo-checkbox-label input {
      margin-top: 2px;
      width: 16px;
      height: 16px;
      accent-color: #5130C1;
      flex-shrink: 0;
    }
    .vwo-grant-impersonate-hint {
      margin: 6px 0 0 26px;
      font-size: 11px;
      color: #888;
      line-height: 1.4;
    }

    /* Account Verify tab */
    .vwo-verify-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 10px 0 14px;
      flex-wrap: wrap;
    }
    .vwo-verify-actions .vwo-btn { width: auto; }
    .vwo-verify-actions .vwo-fetch-time { margin-left: auto; }
    .vwo-verify-summary { padding: 4px 0; }
    .vwo-verify-list {
      list-style: none;
      margin: 6px 0 0;
      padding: 0;
      max-height: 160px;
      overflow: auto;
      border: 1px solid #e8e8f0;
      border-radius: 8px;
      background: #fafafa;
    }
    .vwo-verify-list li {
      padding: 8px 12px;
      font-size: 12px;
      font-family: 'JetBrains Mono', 'Fira Code', monospace;
      border-bottom: 1px solid #eee;
      word-break: break-all;
    }
    .vwo-verify-list li:last-child { border-bottom: none; }

    /* Campaigns & Integrations tab */
    .vwo-ci-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: #555;
      cursor: pointer;
    }
    .vwo-ci-status { font-size: 12px; color: #666; margin-bottom: 12px; }
    .vwo-ci-error, .vwo-ci-status.vwo-ci-error { color: #c62828; }
    .vwo-ci-box {
      margin-top: 6px;
      max-height: 200px;
      overflow: auto;
      border: 1px solid #e8e8f0;
      border-radius: 8px;
      background: #fafafa;
      padding: 6px 10px;
    }
    .vwo-ci-int {
      padding: 6px 0;
      border-bottom: 1px solid #eee;
      font-size: 12px;
    }
    .vwo-ci-int:last-child { border-bottom: none; }
    .vwo-ci-int-name { font-weight: 600; color: #333; }
    .vwo-ci-int-meta { color: #888; font-size: 11px; margin-left: 6px; }
    .vwo-ci-connectors { margin: 4px 0 0 12px; color: #555; font-size: 11px; }
    .vwo-ci-chip {
      display: inline-block;
      padding: 1px 7px;
      margin: 1px 4px 1px 0;
      border-radius: 10px;
      background: #ece8fb;
      color: #372183;
      font-size: 11px;
      white-space: nowrap;
    }
    .vwo-ci-chip.vwo-ci-chip-legacy { background: #fff3e0; color: #8a4b00; }
    .vwo-ci-chip.vwo-ci-chip-off { background: #eee; color: #888; }
    .vwo-ci-table-wrap {
      margin-top: 6px;
      max-height: 320px;
      overflow: auto;
      border: 1px solid #e8e8f0;
      border-radius: 8px;
    }
    .vwo-ci-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .vwo-ci-table th {
      position: sticky;
      top: 0;
      background: #f3f1fb;
      text-align: left;
      padding: 7px 10px;
      font-weight: 700;
      color: #372183;
      border-bottom: 1px solid #e0dcf3;
    }
    .vwo-ci-table td { padding: 7px 10px; border-bottom: 1px solid #eee; vertical-align: top; }
    .vwo-ci-table tr:last-child td { border-bottom: none; }
    .vwo-la-table-wrap { max-height: none; overflow: visible; }
    .vwo-la-test {
      display: grid;
      grid-template-columns: 1.4fr 1fr 1.2fr auto;
      gap: 8px;
      margin-top: 6px;
    }
    .vwo-la-test .vwo-btn { width: auto; }
    .vwo-la-verdict {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      background: #f3f3f6;
      color: #555;
    }
    .vwo-la-verdict.vwo-la-in { background: #e7f6ec; color: #1b7a3a; }
    .vwo-la-verdict.vwo-la-out { background: #fdecea; color: #b3261e; }
    .vwo-la-verdict.vwo-la-unknown { background: #fff3e0; color: #8a4b00; }
    .vwo-la-test-details { margin-top: 6px; }
    .vwo-la-test-result {
      margin: 8px 0 0;
      padding: 8px 10px;
      background: #fafafa;
      border: 1px solid #e8e8f0;
      border-radius: 8px;
      font-family: 'JetBrains Mono', 'Fira Code', monospace;
      font-size: 11px;
      white-space: pre-wrap;
      word-break: break-all;
      max-height: 180px;
      overflow: auto;
      color: #333;
    }
    .vwo-la-path {
      font-family: 'JetBrains Mono', 'Fira Code', monospace;
      font-size: 11px;
      word-break: break-all;
      min-width: 180px;
    }
    .vwo-ci-table a { color: #5130C1; text-decoration: none; }
    .vwo-ci-table a:hover { text-decoration: underline; }
  `;

  const modalStyleTag = document.createElement('style');
  modalStyleTag.textContent = modalCSS;
  document.head.appendChild(modalStyleTag);
  
  closeModal = function () {
    const modal = document.getElementById('vwoImpersonateDebugger');
    if (modal) {
      modal.style.display = 'none';
      document.body.style.overflow = '';
    }
  }

  // Close button
  document.querySelector('.vwo-close').addEventListener('click', closeModal);

  // Tab switching
  document.querySelectorAll('.vwo-tablink').forEach(btn => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.vwo-tablink').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.vwo-tab-content').forEach(t => t.classList.remove('active'));
      this.classList.add('active');
      const tabId = this.dataset.tab + '-tab';
      document.getElementById(tabId).classList.add('active');
      if (this.dataset.tab === 'login-response') fetchAndShowLoginResponse();
      if (this.dataset.tab === 'account-verify') initAccountVerifyTab();
      if (this.dataset.tab === 'campaign-integrations') initCampaignIntegrationsTab();
      if (this.dataset.tab === 'list-attributes') initListAttributesTab();
      if (this.dataset.tab === 'grant-access') initGrantAccessTab();
    });
  });

  // Campaigns & Integrations tab
  // Endpoints mirror migration-validator: GET /campaign (list), GET /campaign/:id, GET /omni/account-integrations
  const CAMPAIGN_TYPES = ['ab', 'experience', 'split', 'targeting', 'multivariate'];
  const CAMPAIGN_DETAIL_CONCURRENCY = 4;
  let vwoCampIntData = null;
  let vwoCampIntLoading = false;

  function extractCampaignItems(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    const arr = data.data || data.campaigns || (data._embedded && data._embedded.items);
    return Array.isArray(arr) ? arr : [];
  }

  function extractOmniIntegrations(body) {
    if (Array.isArray(body)) return body;
    if (!body || typeof body !== 'object') return [];
    if (Array.isArray(body.accountIntegrations)) return body.accountIntegrations;
    const success = body.success;
    if (success && typeof success === 'object') {
      if (Array.isArray(success.accountIntegrations)) return success.accountIntegrations;
      if (Array.isArray(success.data)) return success.data;
      if (success.data && Array.isArray(success.data.accountIntegrations)) return success.data.accountIntegrations;
    }
    if (body.data && Array.isArray(body.data.accountIntegrations)) return body.data.accountIntegrations;
    if (Array.isArray(body.data)) return body.data;
    return [];
  }

  async function fetchJson(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
    return res.json();
  }

  async function runWithLimit(items, limit, worker) {
    let index = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    });
    await Promise.all(runners);
  }

  // Legacy per-campaign flags (ga/ua/gtm/clicktale) live outside omniIntegrations
  function legacyCampaignIntegrations(integrations) {
    if (!integrations || typeof integrations !== 'object') return [];
    const labels = { ga: 'Google Analytics (legacy)', ua: 'Universal Analytics', gtm: 'Google Tag Manager', clicktale: 'Clicktale' };
    return Object.keys(integrations)
      .filter((key) => integrations[key] && integrations[key].enabled === true)
      .map((key) => labels[key] || key);
  }

  function summarizeCampaignIntegrations(detail) {
    const omni = Array.isArray(detail.omniIntegrations) ? detail.omniIntegrations : [];
    return {
      omni: omni.map((row) => ({
        accountIntegrationId: row.accountIntegrationId,
        integrationId: row.integrationId,
        name: row.name || `Integration ${row.integrationId}`,
        isActive: row.isActive !== false,
        isSegment: !!(row.settings && row.settings.isSegment)
      })),
      legacy: legacyCampaignIntegrations(detail.integrations)
    };
  }

  async function loadCampaignIntegrations(accountId, includePaused, onProgress) {
    const qs = (extra) => new URLSearchParams({ accountId, ...extra }).toString();

    const [integrationsBody, ...lists] = await Promise.all([
      fetchJson(`/omni/account-integrations?${qs({ pageSize: 500 })}`).catch((err) => ({ __error: err.message })),
      ...CAMPAIGN_TYPES.map((type) =>
        fetchJson(`/campaign?${qs({ type, filter: 'active', meta: 1, platform: 'website' })}`)
          .then((data) => extractCampaignItems(data).map((c) => ({ ...c, _type: type })))
          .catch(() => [])
      )
    ]);

    const seen = new Set();
    const campaigns = [];
    lists.flat().forEach((c) => {
      if (c && c.id != null && !seen.has(c.id)) {
        seen.add(c.id);
        campaigns.push(c);
      }
    });

    const wanted = campaigns.filter((c) => {
      const status = String(c.status || '').toUpperCase();
      return includePaused || status === 'RUNNING';
    });

    const rows = [];
    let done = 0;
    await runWithLimit(wanted, CAMPAIGN_DETAIL_CONCURRENCY, async (campaign) => {
      let detail = null;
      let error = null;
      try {
        detail = await fetchJson(`/campaign/${campaign.id}?${qs({ skipReportsData: true })}`);
      } catch (err) {
        error = err.message;
      }
      rows.push({
        id: campaign.id,
        name: campaign.name || (detail && detail.name) || '',
        type: campaign.type || campaign._type,
        status: campaign.status || (detail && detail.status) || '',
        integrations: detail ? summarizeCampaignIntegrations(detail) : { omni: [], legacy: [] },
        error
      });
      done += 1;
      onProgress(done, wanted.length);
    });

    rows.sort((a, b) => Number(b.id) - Number(a.id));

    return {
      accountId,
      fetchedAt: new Date().toISOString(),
      includePaused,
      accountIntegrations: integrationsBody && integrationsBody.__error ? [] : extractOmniIntegrations(integrationsBody),
      accountIntegrationsError: integrationsBody && integrationsBody.__error ? integrationsBody.__error : null,
      totalActiveListed: campaigns.length,
      campaigns: rows
    };
  }

  function renderAccountIntegrations(list, error) {
    const box = document.getElementById('vwoAccIntList');
    document.getElementById('vwoAccIntCount').textContent = error ? '' : `(${list.length})`;
    if (error) {
      box.innerHTML = `<div class="vwo-ff-empty">Could not load: ${escapeHtml(error)}</div>`;
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="vwo-ff-empty">No integrations configured</div>';
      return;
    }
    box.innerHTML = list.map((parent) => {
      const connectors = Array.isArray(parent.connectors) ? parent.connectors : [];
      const features = parent.features || {};
      const kinds = Object.keys(features).filter((k) => features[k] === true);
      const connectorHtml = connectors.length
        ? `<div class="vwo-ci-connectors">${connectors.map((c) => {
            const type = c.type || (c.integration && c.integration.type) || '';
            const status = c.connectionStatus || c.status || '';
            return `• ${escapeHtml(c.name || `#${c.id}`)} <span class="vwo-ci-int-meta">${escapeHtml([type, status, c.id ? `id ${c.id}` : ''].filter(Boolean).join(' · '))}</span>`;
          }).join('<br>')}</div>`
        : '';
      return `<div class="vwo-ci-int">
        <span class="vwo-ci-int-name">${escapeHtml(parent.name || `Integration ${parent.id}`)}</span>
        <span class="vwo-ci-int-meta">${escapeHtml([parent.status, kinds.join('/'), `${connectors.length} connector(s)`].filter(Boolean).join(' · '))}</span>
        ${connectorHtml}
      </div>`;
    }).join('');
  }

  function renderIntegrationUsage(rows) {
    const box = document.getElementById('vwoIntUsageList');
    const usage = new Map();
    rows.forEach((row) => {
      const names = new Set([
        ...row.integrations.omni.map((o) => o.name),
        ...row.integrations.legacy
      ]);
      names.forEach((name) => {
        if (!usage.has(name)) usage.set(name, []);
        usage.get(name).push(row.id);
      });
    });
    if (!usage.size) {
      box.innerHTML = '<div class="vwo-ff-empty">No integrations used by these campaigns</div>';
      return;
    }
    box.innerHTML = [...usage.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, ids]) => `<div class="vwo-ci-int">
        <span class="vwo-ci-int-name">${escapeHtml(name)}</span>
        <span class="vwo-ci-int-meta">${ids.length} campaign(s): ${escapeHtml(ids.join(', '))}</span>
      </div>`)
      .join('');
  }

  function renderCampIntData(data, accountId, elapsedMs) {
    const statusEl = document.getElementById('vwoCampIntStatus');
    const timeEl = document.getElementById('vwoCampIntFetchTime');
    const includePaused = !!data.includePaused;

    renderAccountIntegrations(data.accountIntegrations || [], data.accountIntegrationsError);
    renderIntegrationUsage(data.campaigns || []);
    renderCampaignRows(data.campaigns || [], accountId);

    const failed = (data.campaigns || []).filter((r) => r.error).length;
    statusEl.className = 'vwo-ci-status';
    statusEl.textContent = `Account ${accountId} · ${(data.campaigns || []).length} ${includePaused ? 'active-list' : 'running'} campaign(s)` +
      (failed ? ` · ${failed} detail fetch(es) failed` : '');

    if (elapsedMs != null) {
      timeEl.textContent = `Fetched in ${elapsedMs}ms · ${new Date().toLocaleTimeString()}`;
    } else {
      const fetchedAt = data.fetchedAt ? new Date(data.fetchedAt) : null;
      timeEl.textContent = fetchedAt && !Number.isNaN(fetchedAt.getTime())
        ? fetchedAt.toLocaleTimeString()
        : '';
    }
  }

  function renderCampaignRows(rows, accountId) {
    const body = document.getElementById('vwoRunningCampBody');
    document.getElementById('vwoRunningCampCount').textContent = `(${rows.length})`;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="5" class="vwo-ff-empty">No matching campaigns</td></tr>';
      return;
    }
    const base = getVwoBaseUrl();
    body.innerHTML = rows.map((row) => {
      const chips = [
        ...row.integrations.omni.map((o) =>
          `<span class="vwo-ci-chip${o.isActive ? '' : ' vwo-ci-chip-off'}" title="integrationId ${escapeHtml(o.integrationId)} · accountIntegrationId ${escapeHtml(o.accountIntegrationId)}${o.isSegment ? ' · segment' : ''}">${escapeHtml(o.name)}</span>`),
        ...row.integrations.legacy.map((name) => `<span class="vwo-ci-chip vwo-ci-chip-legacy">${escapeHtml(name)}</span>`)
      ];
      const intCell = row.error
        ? `<span class="vwo-ci-error">${escapeHtml(row.error)}</span>`
        : (chips.length ? chips.join('') : '<span class="vwo-ci-int-meta">None</span>');
      const link = `${base}#/test/${encodeURIComponent(row.type)}/${encodeURIComponent(row.id)}/report?accountId=${encodeURIComponent(accountId)}`;
      return `<tr>
        <td><a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(row.id)}</a></td>
        <td>${escapeHtml(row.name)}</td>
        <td>${escapeHtml(row.type)}</td>
        <td>${escapeHtml(row.status)}</td>
        <td>${intCell}</td>
      </tr>`;
    }).join('');
  }

  function accountIdOnThisRequest() {
    const hashMatch = (window.location.hash || '').match(/[?&#]accountId=([0-9]+)/);
    if (hashMatch) return hashMatch[1];
    const searchMatch = (window.location.search || '').match(/[?&]accountId=([0-9]+)/);
    if (searchMatch) return searchMatch[1];
    return '';
  }

  function resolveCampIntAccountId() {
    const requestedAccountId = accountIdOnThisRequest();
    if (requestedAccountId) return Promise.resolve(requestedAccountId);
    return fetch('/login', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => String(data.accountId || (data.currentAccount && data.currentAccount.id) || ''))
      .catch(() => '');
  }

  async function fetchAndShowCampaignIntegrations() {
    if (vwoCampIntLoading) return;
    vwoCampIntLoading = true;
    const statusEl = document.getElementById('vwoCampIntStatus');
    const timeEl = document.getElementById('vwoCampIntFetchTime');
    const includePaused = document.getElementById('vwoCampIntIncludePaused').checked;
    const start = Date.now();
    statusEl.className = 'vwo-ci-status';
    statusEl.textContent = 'Fetching campaigns and integrations…';
    timeEl.textContent = '';

    try {
      const accountId = await resolveCampIntAccountId();
      if (!accountId) throw new Error('Could not resolve account ID');

      const data = await loadCampaignIntegrations(accountId, includePaused, (done, total) => {
        statusEl.textContent = `Fetching campaign details… ${done}/${total}`;
      });
      vwoCampIntData = data;
      await writeCampIntCache(data);
      renderCampIntData(data, accountId, Date.now() - start);
    } catch (err) {
      statusEl.className = 'vwo-ci-status vwo-ci-error';
      statusEl.textContent = 'Error: ' + err.message;
    } finally {
      vwoCampIntLoading = false;
    }
  }

  async function initCampaignIntegrationsTab() {
    if (vwoCampIntLoading) return;
    vwoCampIntLoading = true;

    let shouldFetch = false;
    try {
      const accountId = await resolveCampIntAccountId();
      const memoryMatches = vwoCampIntData && accountId && String(vwoCampIntData.accountId) === String(accountId) && isCampIntCacheFresh(vwoCampIntData);
      if (memoryMatches) {
        const pausedEl = document.getElementById('vwoCampIntIncludePaused');
        if (pausedEl) pausedEl.checked = !!vwoCampIntData.includePaused;
        renderCampIntData(vwoCampIntData, accountId);
      } else {
        vwoCampIntData = null;

        if (!accountId) {
          shouldFetch = true;
        } else {
          const cached = await readCampIntCacheForAccount(accountId);
          if (cached) {
            const pausedEl = document.getElementById('vwoCampIntIncludePaused');
            if (pausedEl) pausedEl.checked = !!cached.includePaused;
            vwoCampIntData = cached;
            renderCampIntData(cached, accountId);
          } else {
            shouldFetch = true;
          }
        }
      }
    } finally {
      vwoCampIntLoading = false;
    }

    if (shouldFetch) fetchAndShowCampaignIntegrations();
  }

  // List Attributes tab — same endpoints the app's Attributes List page uses
  let vwoListAttrData = null;
  let vwoListAttrLoading = false;

  function pickField(obj, keys) {
    for (const key of keys) {
      const value = key.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  }

  function formatListAttrDate(value) {
    if (value === undefined) return '—';
    const num = Number(value);
    const date = Number.isFinite(num) && String(value).length >= 10
      ? new Date(String(value).length === 10 ? num * 1000 : num)
      : new Date(value);
    return isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function normalizeListAttributes(body) {
    if (Array.isArray(body)) return body;
    if (body && typeof body === 'object') {
      for (const key of ['data', 'items', 'listAttributes', 'attributes']) {
        if (Array.isArray(body[key])) return body[key];
      }
    }
    return [];
  }

  function renderListAttrUsage(usage, error) {
    const box = document.getElementById('vwoListAttrUsage');
    if (error) {
      box.innerHTML = `<div class="vwo-ff-empty">Could not load usage: ${escapeHtml(error)}</div>`;
      return;
    }
    if (usage == null || (typeof usage === 'object' && !Object.keys(usage).length)) {
      box.innerHTML = '<div class="vwo-ff-empty">No usage data</div>';
      return;
    }
    if (typeof usage !== 'object') {
      box.innerHTML = `<div class="vwo-ci-int">${escapeHtml(usage)}</div>`;
      return;
    }
    box.innerHTML = Object.keys(usage).map((key) => {
      const value = usage[key];
      const shown = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `<div class="vwo-ci-int"><span class="vwo-ci-int-name">${escapeHtml(key)}</span> <span class="vwo-ci-int-meta">${escapeHtml(shown)}</span></div>`;
    }).join('');
  }

  function renderListAttrRows() {
    const body = document.getElementById('vwoListAttrBody');
    const countEl = document.getElementById('vwoListAttrCount');
    if (!vwoListAttrData) return;

    const currentOnly = document.getElementById('vwoListAttrCurrentOnly').checked;
    const query = document.getElementById('vwoListAttrSearch').value.trim().toLowerCase();
    const accountId = String(vwoListAttrData.accountId || '');

    const rows = vwoListAttrData.lists.filter((item) => {
      const ownerId = String(pickField(item, ['accountInfo.id', 'accountId']) ?? '');
      if (currentOnly && accountId && ownerId && ownerId !== accountId) return false;
      if (!query) return true;
      const haystack = [item.id, item.name, item.description].map((v) => String(v ?? '').toLowerCase()).join(' ');
      return haystack.includes(query);
    });

    const columns = [
      { label: 'ID', get: (item) => item.id },
      { label: 'Name', get: (item) => item.name },
      { label: 'Description', get: (item) => item.description },
      { label: 'File Path', get: (item) => item.filePath, className: 'vwo-la-path' },
      { label: 'List Key', get: (item) => resolveListKey(item), className: 'vwo-la-path' },
      {
        label: 'Workspace',
        get: (item) => {
          const name = pickField(item, ['accountInfo.name']);
          const id = pickField(item, ['accountInfo.id', 'accountId']);
          return [name, id != null ? `#${id}` : ''].filter(Boolean).join(' ') || undefined;
        }
      },
      { label: 'Size', get: (item) => pickField(item, ['count', 'size', 'totalCount', 'userCount', 'usersCount', 'listSize', 'totalRecords', 'recordCount']) },
      { label: 'Status', get: (item) => pickField(item, ['status', 'processingStatus', 'uploadStatus', 'state']) },
      {
        label: 'Updated',
        get: (item) => {
          const value = pickField(item, ['updatedAt', 'modifiedOn', 'updatedOn', 'createdAt', 'createdOn']);
          return value === undefined ? undefined : formatListAttrDate(value);
        }
      }
    ];
    const hasValue = (value) => value !== undefined && value !== null && value !== '';
    const visible = columns.filter((col) => vwoListAttrData.lists.some((item) => hasValue(col.get(item))));

    document.getElementById('vwoListAttrHead').innerHTML =
      `<tr>${visible.map((col) => `<th>${escapeHtml(col.label)}</th>`).join('')}</tr>`;

    countEl.textContent = `(${rows.length} of ${vwoListAttrData.lists.length})`;
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="${visible.length || 1}" class="vwo-ff-empty">No matching lists</td></tr>`;
      return;
    }

    body.innerHTML = rows.map((item) => `<tr>${visible.map((col) => {
      const value = col.get(item);
      const content = !hasValue(value) ? '' : (col.html ? col.html(value) : escapeHtml(value));
      return `<td${col.className ? ` class="${col.className}"` : ''}>${content}</td>`;
    }).join('')}</tr>`).join('');
  }

  // The `list` param for dev.visualwebsiteoptimizer.com/list is a short hex key (e.g. 6b2066586df62).
  // Field name isn't documented, so try named fields, then any hex-looking string, then the file path.
  const LIST_KEY_PATTERN = /^[0-9a-f]{8,32}$/i;

  function resolveListKey(item) {
    if (!item || typeof item !== 'object') return undefined;
    for (const field of ['listKey', 'key', 'hash', 'listHash', 'listId', 'uid', 'uuid', 'fileKey', 'fileName']) {
      const value = item[field];
      if (typeof value === 'string' && LIST_KEY_PATTERN.test(value.replace(/\.[a-z0-9]+$/i, ''))) {
        return value.replace(/\.[a-z0-9]+$/i, '');
      }
    }
    for (const value of Object.values(item)) {
      if (typeof value === 'string' && LIST_KEY_PATTERN.test(value)) return value;
    }
    if (typeof item.filePath === 'string') {
      const match = item.filePath.match(/([0-9a-f]{8,32})(?:\.[a-z0-9]+)?(?:[?#].*)?$/i)
        || item.filePath.match(/\/([0-9a-f]{8,32})(?=[/.]|$)/i);
      if (match) return match[1];
    }
    return undefined;
  }

  function populateListAttrTestSelect() {
    const select = document.getElementById('vwoListAttrTestList');
    if (!select || !vwoListAttrData) return;
    const previous = select.value;
    const options = vwoListAttrData.lists
      .map((item) => ({ key: resolveListKey(item), name: item.name || `#${item.id}` }))
      .filter((opt) => opt.key);
    select.innerHTML = options.length
      ? options.map((opt) => `<option value="${escapeHtml(opt.key)}">${escapeHtml(opt.name)} · ${escapeHtml(opt.key)}</option>`).join('')
      : '<option value="">No list key found — type one below</option>';
    if (previous && options.some((opt) => opt.key === previous)) select.value = previous;
  }

  // /list responds 1 when the value is in the list and 0 when it isn't (plain or wrapped in JSON)
  function parseListMembership(text) {
    const raw = String(text || '').trim();
    if (raw === '1' || raw === '0') return raw === '1';
    let parsed;
    try { parsed = JSON.parse(raw); } catch (_) { return null; }
    const pick = (v) => {
      if (v === 1 || v === '1' || v === true) return true;
      if (v === 0 || v === '0' || v === false) return false;
      return null;
    };
    const direct = pick(parsed);
    if (direct !== null) return direct;
    if (parsed && typeof parsed === 'object') {
      const values = Object.values(parsed).map(pick).filter((v) => v !== null);
      if (values.length === 1) return values[0];
    }
    return null;
  }

  function setListAttrVerdict(text, kind) {
    const el = document.getElementById('vwoListAttrTestVerdict');
    el.className = 'vwo-la-verdict' + (kind ? ` vwo-la-${kind}` : '');
    el.textContent = text;
  }

  function runListAttrTest() {
    const resultEl = document.getElementById('vwoListAttrTestResult');
    const listKey = (document.getElementById('vwoListAttrTestKey').value.trim()
      || document.getElementById('vwoListAttrTestList').value || '').trim();
    const value = document.getElementById('vwoListAttrTestValue').value.trim();
    const accountId = String((vwoListAttrData && vwoListAttrData.accountId) || '');

    if (!accountId || !listKey || !value) {
      setListAttrVerdict('Need account ID, list key, and a value to test.', 'unknown');
      resultEl.textContent = '—';
      return;
    }

    setListAttrVerdict('Testing…');
    resultEl.textContent = '—';
    const start = Date.now();

    chrome.runtime.sendMessage(
      { action: 'testListAttributeValue', accountId, listKey, value },
      (response) => {
        if (chrome.runtime.lastError || !response || response.error) {
          const message = (chrome.runtime.lastError && chrome.runtime.lastError.message)
            || (response && response.error) || 'No response';
          setListAttrVerdict('Error: ' + message, 'out');
          resultEl.textContent = response && response.url ? `${response.url}\n\n${message}` : message;
          return;
        }

        let body = response.text || '';
        try { body = JSON.stringify(JSON.parse(body), null, 2); } catch (_) {}
        resultEl.textContent = `HTTP ${response.status} · ${Date.now() - start}ms\n${response.url}\n\n${body || '(empty response)'}`;

        const member = response.ok ? parseListMembership(response.text) : null;
        if (member === true) {
          setListAttrVerdict(`✓ "${value}" is part of the list`, 'in');
        } else if (member === false) {
          setListAttrVerdict(`✗ "${value}" is not part of the list`, 'out');
        } else {
          setListAttrVerdict(
            response.ok ? 'Unexpected response — open Response to see it' : `HTTP ${response.status} — open Response for details`,
            'unknown'
          );
        }
      }
    );
  }

  async function fetchAndShowListAttributes() {
    if (vwoListAttrLoading) return;
    vwoListAttrLoading = true;
    const statusEl = document.getElementById('vwoListAttrStatus');
    const timeEl = document.getElementById('vwoListAttrFetchTime');
    const rawEl = document.getElementById('vwoListAttrRaw');
    const start = Date.now();
    statusEl.className = 'vwo-ci-status';
    statusEl.textContent = 'Fetching list attributes…';
    timeEl.textContent = '';

    try {
      const accountId = await resolveCampIntAccountId();
      const [listBody, usageResult] = await Promise.all([
        fetchJson('/account/listAttribute'),
        fetchJson('/account/list-attributes/usage')
          .then((usage) => ({ usage }))
          .catch((err) => ({ error: err.message }))
      ]);

      vwoListAttrData = {
        accountId,
        fetchedAt: new Date().toISOString(),
        lists: normalizeListAttributes(listBody),
        usage: usageResult.usage ?? null,
        usageError: usageResult.error || null
      };

      rawEl.textContent = JSON.stringify(listBody, null, 2);
      renderListAttrUsage(vwoListAttrData.usage, vwoListAttrData.usageError);
      renderListAttrRows();
      populateListAttrTestSelect();

      statusEl.textContent = `Account ${accountId || '—'} · ${vwoListAttrData.lists.length} list(s) returned`;
      timeEl.textContent = `Fetched in ${Date.now() - start}ms · ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      statusEl.className = 'vwo-ci-status vwo-ci-error';
      statusEl.textContent = 'Error: ' + err.message;
      rawEl.textContent = 'Error: ' + err.message;
    } finally {
      vwoListAttrLoading = false;
    }
  }

  function initListAttributesTab() {
    if (!vwoListAttrData) fetchAndShowListAttributes();
  }

  document.getElementById('vwoRefreshListAttr').addEventListener('click', fetchAndShowListAttributes);
  document.getElementById('vwoListAttrCurrentOnly').addEventListener('change', renderListAttrRows);
  document.getElementById('vwoListAttrSearch').addEventListener('input', renderListAttrRows);
  document.getElementById('vwoListAttrTestBtn').addEventListener('click', runListAttrTest);
  document.getElementById('vwoListAttrTestValue').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      runListAttrTest();
    }
  });
  document.getElementById('vwoCopyListAttr').addEventListener('click', function () {
    if (!vwoListAttrData) return;
    navigator.clipboard.writeText(JSON.stringify(vwoListAttrData, null, 2)).then(() => {
      const btn = this;
      const original = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = original; }, 1200);
    }).catch(() => {});
  });

  document.getElementById('vwoRefreshCampInt').addEventListener('click', fetchAndShowCampaignIntegrations);
  document.getElementById('vwoCampIntIncludePaused').addEventListener('change', fetchAndShowCampaignIntegrations);
  document.getElementById('vwoCopyCampInt').addEventListener('click', function () {
    if (!vwoCampIntData) return;
    navigator.clipboard.writeText(JSON.stringify(vwoCampIntData, null, 2)).then(() => {
      const btn = this;
      const original = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = original; }, 1200);
    }).catch(() => {});
  });

  function renderIpList(listEl, items) {
    listEl.innerHTML = '';
    if (!items || !items.length) {
      listEl.innerHTML = '<li class="vwo-ff-empty">None</li>';
      return;
    }
    items.forEach(item => {
      const li = document.createElement('li');
      li.textContent = typeof item === 'string' ? item : JSON.stringify(item);
      listEl.appendChild(li);
    });
  }

  function fetchAndShowAccountVerify(accountId) {
    const timeEl = document.getElementById('vwoAccountVerifyFetchTime');
    const rawEl = document.getElementById('vwoAccountVerifyResponse');
    const start = Date.now();

    rawEl.textContent = 'Fetching…';
    timeEl.textContent = '';

    const url = `/account?accountId=${encodeURIComponent(accountId)}`;
    fetch(url, { credentials: 'include' })
      .then(r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(data => {
        document.getElementById('verifyAccountName').textContent = data.name || '—';
        document.getElementById('verifyAccountId').textContent = data.id || accountId;
        const verifyDcEl = document.getElementById('verifyDataCenter');
        if (verifyDcEl) {
          verifyDcEl.textContent = formatDataCenterLabel(data.dataLocation);
          verifyDcEl.title = data.dataLocation || '';
        }
        document.getElementById('verifyTimezone').textContent = data.timezone || '—';
        document.getElementById('verifyTimezoneOffset').textContent = data.timezoneOffset || '—';

        const regexIps = (data.excludedIps && data.excludedIps.regex) || [];
        const rangeIps = (data.excludedIps && data.excludedIps.range) || [];

        document.getElementById('verifyExcludedIpCount').textContent = `(${regexIps.length})`;
        document.getElementById('verifyExcludedRangeCount').textContent = `(${rangeIps.length})`;

        renderIpList(document.getElementById('verifyExcludedIps'), regexIps);
        renderIpList(document.getElementById('verifyExcludedRanges'), rangeIps);

        rawEl.textContent = JSON.stringify(data, null, 2);
        timeEl.textContent = `Fetched in ${Date.now() - start}ms · ${new Date().toLocaleTimeString()}`;
      })
      .catch(err => {
        const verifyDcEl = document.getElementById('verifyDataCenter');
        if (verifyDcEl) verifyDcEl.textContent = '—';
        document.getElementById('verifyTimezone').textContent = '—';
        document.getElementById('verifyTimezoneOffset').textContent = '—';
        renderIpList(document.getElementById('verifyExcludedIps'), []);
        renderIpList(document.getElementById('verifyExcludedRanges'), []);
        rawEl.textContent = 'Error: ' + err.message;
        timeEl.textContent = '';
      });
  }

  function initAccountVerifyTab() {
    const input = document.getElementById('verifyAccountIdInput');

    function resolveAndFetch() {
      const typed = input.value.trim();
      if (typed) {
        fetchAndShowAccountVerify(typed);
        return;
      }

      chrome.storage.local.get(['currentAccountId'], function (result) {
        if (result.currentAccountId) {
          input.value = result.currentAccountId;
          fetchAndShowAccountVerify(result.currentAccountId);
          return;
        }

        fetch('/login')
          .then(r => r.json())
          .then(data => {
            if (data.accountId) {
              input.value = data.accountId;
              fetchAndShowAccountVerify(data.accountId);
            } else {
              document.getElementById('vwoAccountVerifyResponse').textContent =
                'No account ID available. Enter one and click Fetch.';
            }
          })
          .catch(() => {
            document.getElementById('vwoAccountVerifyResponse').textContent =
              'Could not resolve account ID. Enter one and click Fetch.';
          });
      });
    }

    resolveAndFetch();
  }

  document.getElementById('vwoRefreshAccountVerify').addEventListener('click', function () {
    const accountId = document.getElementById('verifyAccountIdInput').value.trim();
    if (!accountId) {
      initAccountVerifyTab();
      return;
    }
    fetchAndShowAccountVerify(accountId);
  });

  document.getElementById('vwoCopyAccountVerify').addEventListener('click', function () {
    const text = document.getElementById('vwoAccountVerifyResponse').textContent;
    navigator.clipboard.writeText(text).then(() => {
      this.textContent = 'Copied!';
      setTimeout(() => { this.textContent = 'Copy JSON'; }, 1500);
    });
  });

  document.getElementById('verifyAccountIdInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('vwoRefreshAccountVerify').click();
    }
  });

  function setGrantAccessView(loggedIn, statusText) {
    const loginGate = document.getElementById('vwoGrantLoginGate');
    const formWrap = document.getElementById('vwoGrantFormWrap');
    const gateStatus = document.getElementById('vwoGrantSessionStatus');
    const loggedInStatus = document.getElementById('vwoGrantLoggedInStatus');

    if (loggedIn) {
      loginGate.style.display = 'none';
      formWrap.style.display = 'block';
      loggedInStatus.textContent = statusText || 'Admin session active';
      loggedInStatus.className = 'vwo-grant-session ok';
    } else {
      loginGate.style.display = 'block';
      formWrap.style.display = 'none';
      gateStatus.textContent = statusText || 'Not logged in to VWO admin.';
      gateStatus.className = 'vwo-grant-session warn';
    }
  }

  function prefillGrantAccessForm() {
    const emailInput = document.getElementById('grantImpersonatorEmail');
    if (!emailInput.value) {
      emailInput.value = 'palash.soni@wingify.com';
    }

    chrome.storage.local.get(['currentAccountId'], function (result) {
      const accountInput = document.getElementById('grantAccountId');
      if (result.currentAccountId && !accountInput.value) {
        accountInput.value = result.currentAccountId;
      }
    });

    fetch('/login')
      .then(r => r.json())
      .then(data => {
        const accountInput = document.getElementById('grantAccountId');
        if (data.accountId && !accountInput.value) {
          accountInput.value = data.accountId;
        }
      })
      .catch(() => {});
  }

  function checkGrantAdminSession(preserveResult) {
    const errorEl = document.getElementById('grantAccessError');
    const resultEl = document.getElementById('grantAccessResult');
    const gateStatus = document.getElementById('vwoGrantSessionStatus');

    if (!preserveResult && errorEl && resultEl) {
      errorEl.textContent = '';
      resultEl.style.display = 'none';
    }

    gateStatus.textContent = 'Checking admin session…';
    gateStatus.className = 'vwo-grant-session';
    document.getElementById('vwoGrantLoginGate').style.display = 'block';
    document.getElementById('vwoGrantFormWrap').style.display = 'none';

    chrome.runtime.sendMessage({ action: 'checkAdminSession' }, function (response) {
      if (chrome.runtime.lastError) {
        setGrantAccessView(false, 'Extension error: ' + chrome.runtime.lastError.message);
        return;
      }

      if (response && response.success) {
        setGrantAccessView(true, 'Admin session active (token: ' + response.tokenPreview + ')');
        prefillGrantAccessForm();
      } else {
        setGrantAccessView(false, (response && response.error) || 'Not logged in. Click Login to Admin, then Refresh.');
      }
    });
  }

  function initGrantAccessTab(preserveResult) {
    checkGrantAdminSession(preserveResult);
  }

  document.getElementById('vwoOpenAdminLogin').addEventListener('click', function () {
    chrome.runtime.sendMessage({ action: 'openAdminLogin' });
  });

  document.getElementById('vwoRefreshGrantSession').addEventListener('click', function () {
    checkGrantAdminSession(false);
  });

  // /login Response tab logic
  let vwoLoginResponseRaw = '';
  let vwoLoginMatchIndex = 0;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function updateLoginMatchHighlight(marks, countEl) {
    if (!marks.length) {
      countEl.textContent = 'No matches';
      return;
    }
    marks.forEach((m) => m.classList.remove('vwo-login-match-active'));
    vwoLoginMatchIndex = ((vwoLoginMatchIndex % marks.length) + marks.length) % marks.length;
    const active = marks[vwoLoginMatchIndex];
    active.classList.add('vwo-login-match-active');
    active.scrollIntoView({ block: 'nearest' });
    countEl.textContent = (vwoLoginMatchIndex + 1) + ' of ' + marks.length;
  }

  function renderLoginResponse(query, resetIndex) {
    const pre = document.getElementById('vwoLoginResponse');
    const countEl = document.getElementById('vwoLoginSearchCount');
    const q = (query || '').trim();

    if (!vwoLoginResponseRaw) {
      pre.textContent = 'Loading…';
      countEl.textContent = '';
      return;
    }

    if (!q) {
      pre.textContent = vwoLoginResponseRaw;
      countEl.textContent = '';
      vwoLoginMatchIndex = 0;
      return;
    }

    if (resetIndex) vwoLoginMatchIndex = 0;

    const escaped = escapeHtml(vwoLoginResponseRaw);
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let matchCount = 0;
    const highlighted = escaped.replace(pattern, (match) => {
      matchCount += 1;
      return '<mark>' + match + '</mark>';
    });

    pre.innerHTML = highlighted;
    const marks = Array.from(pre.querySelectorAll('mark'));
    updateLoginMatchHighlight(marks, countEl);
  }

  function cycleLoginMatch(delta) {
    const pre = document.getElementById('vwoLoginResponse');
    const countEl = document.getElementById('vwoLoginSearchCount');
    const marks = Array.from(pre.querySelectorAll('mark'));
    if (!marks.length) return;
    vwoLoginMatchIndex += delta;
    updateLoginMatchHighlight(marks, countEl);
  }

  function fetchAndShowLoginResponse() {
    const pre = document.getElementById('vwoLoginResponse');
    const timeEl = document.getElementById('vwoLoginFetchTime');
    const searchEl = document.getElementById('vwoLoginSearch');
    const countEl = document.getElementById('vwoLoginSearchCount');
    vwoLoginResponseRaw = '';
    vwoLoginMatchIndex = 0;
    pre.textContent = 'Fetching…';
    countEl.textContent = '';
    const start = Date.now();
    fetch('/login')
      .then(r => r.json())
      .then(data => {
        vwoLoginResponseRaw = JSON.stringify(data, null, 2);
        timeEl.textContent = `Fetched in ${Date.now() - start}ms · ${new Date().toLocaleTimeString()}`;
        renderLoginResponse(searchEl.value, true);
      })
      .catch(err => {
        vwoLoginResponseRaw = '';
        pre.textContent = 'Error: ' + err.message;
        timeEl.textContent = '';
        countEl.textContent = '';
      });
  }

  document.getElementById('vwoRefreshLogin').addEventListener('click', fetchAndShowLoginResponse);

  document.getElementById('vwoLoginSearch').addEventListener('input', function () {
    renderLoginResponse(this.value, true);
  });

  document.getElementById('vwoLoginSearch').addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    cycleLoginMatch(event.shiftKey ? -1 : 1);
  });

  document.getElementById('vwoCopyLogin').addEventListener('click', function () {
    const text = vwoLoginResponseRaw || document.getElementById('vwoLoginResponse').textContent;
    navigator.clipboard.writeText(text).then(() => {
      this.textContent = 'Copied!';
      setTimeout(() => { this.textContent = 'Copy JSON'; }, 1500);
    });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      document.getElementById('vwoImpersonateDebugger').style.display = 'none';
    }
  });
  
  // Add submit event listener to the form
  document.getElementById('accountIdForm').addEventListener('submit', function (event) {
    // Prevent the default form submission behavior
    event.preventDefault();

    // Get the account ID input value
    const accountId = document.getElementById('accountIdInput').value;

    // Call the function to switch account
    VWoImpLoginData.switchAccount(accountId);
  });

  function openEnvForTaNo(taNo, kind) {
    const id = String(taNo || '').trim();
    const errorEl = document.getElementById('errorMessage');
    if (!/^\d+$/.test(id)) {
      if (errorEl) errorEl.textContent = 'Enter a valid TA number (e.g. 8).';
      return;
    }
    if (errorEl) errorEl.textContent = '';
    chrome.storage.local.set({ lastTaNo: id });
    const url = kind === 'v2admin'
      ? `https://vwotestapp${id}-v2admin.vwo.com/login.php#account`
      : `https://vwotestapp${id}.wingify.com/#/login`;
    window.open(url, '_blank');
  }

  document.getElementById('openTestappButton').addEventListener('click', function () {
    openEnvForTaNo(document.getElementById('testappTaNoInput').value, 'testapp');
  });

  document.getElementById('openV2AdminButton').addEventListener('click', function () {
    openEnvForTaNo(document.getElementById('testappTaNoInput').value, 'v2admin');
  });

  document.getElementById('testappTaNoInput').addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      openEnvForTaNo(this.value, event.shiftKey ? 'v2admin' : 'testapp');
    }
  });

  chrome.storage.local.get(['lastTaNo'], function (result) {
    const taInput = document.getElementById('testappTaNoInput');
    if (taInput && !taInput.value && result.lastTaNo) {
      taInput.value = result.lastTaNo;
    }
  });

  // Add clipboard paste functionality to accountIdInput
  const accountIdInput = document.getElementById('accountIdInput');
  
  // Create error message element — appended after the input-row, not inside it
  const errorDiv = document.createElement('div');
  errorDiv.style.color = '#f44336';
  errorDiv.style.fontSize = '12px';
  errorDiv.style.marginTop = '4px';
  errorDiv.style.display = 'none';
  accountIdInput.parentElement.insertAdjacentElement('afterend', errorDiv);
  
  let errorTimeout;
  
  // Function to show error message
  function showError(message) {
    // Clear any existing timeout
    if (errorTimeout) {
      clearTimeout(errorTimeout);
    }
    
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
    
    // Set new timeout
    errorTimeout = setTimeout(() => {
      errorDiv.style.display = 'none';
    }, 10000);
  }
  
  // Function to validate and set account ID
  function handleAccountIdPaste(text) {
    // Remove commas and any whitespace
    const cleanText = text.replace(/,/g, '').replace(/\s/g, '');
    
    // Extract 6 to 9 digit numbers from the text
    const matches = cleanText.match(/\d{6,9}/);
    
    if (matches) {
      // Found a valid account ID
      const accountId = matches[0];
      accountIdInput.value = accountId;
      errorDiv.style.display = 'none';
    } else {
      // Check if the text contains letters
      if (/[a-zA-Z]/.test(text)) {
        showError('⚠️ Please paste a numeric account ID, not a string');
      } else {
        showError('⚠️ No valid 6–9 digit account ID found in the pasted text');
      }
    }
  }

  // Trigger clipboard read now that modal is open
  readClipboardOnce();

  // Handle paste event
  accountIdInput.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text');
    handleAccountIdPaste(text);
  });

  // switch to campaign
  function redirectToReport() {
    // Get the campaign ID input value
    const campaignId = document.getElementById('campaignIdInput').value;

    // Build campaign report URL on the current domain
    const url = `${getVwoBaseUrl()}#/test/ab/${campaignId}/report`;

    // Redirect the window to the constructed URL
    window.location.href = url;
  }

  // switch to campaign on form submit
  document.getElementById('campaignIdForm').addEventListener('submit', function (event) {
    event.preventDefault(); // Prevent default form submission behavior
    redirectToReport(); // Call the function to redirect to the report
    document.getElementById('campaignIdForm').reset();
    closeModal();
  });


  // Add click event listener to the back button
  document.getElementById('backButton').addEventListener('click', function () {
    VWoImpLoginData.exitImpersonate();
  });

  // Tab switching is handled above via .vwo-tablink listeners

  // Set current date for the date pickers
  const today = new Date();
  const fromDateInput = document.getElementById('fromDate');
  const toDateInput = document.getElementById('toDate');
  
  if (fromDateInput && toDateInput) {
    const formattedDate = today.toISOString().split('T')[0];
    fromDateInput.value = formattedDate;
    toDateInput.value = formattedDate;
  }

  // Add converter functionality
  document.getElementById('convertBtn').addEventListener('click', convertToUTC);

  document.getElementById('grantAccessForm').addEventListener('submit', function (event) {
    event.preventDefault();

    const errorEl = document.getElementById('grantAccessError');
    const resultEl = document.getElementById('grantAccessResult');
    const submitBtn = document.getElementById('grantAccessBtn');
    const alsoImpersonateEl = document.getElementById('grantAlsoImpersonate');
    errorEl.textContent = '';
    resultEl.style.display = 'none';

    const impersonatorEmailId = document.getElementById('grantImpersonatorEmail').value.trim() || 'palash.soni@wingify.com';
    const accountId = document.getElementById('grantAccountId').value.trim();
    const userId = document.getElementById('grantUserId').value.trim();
    const permissionId = document.getElementById('grantPermissionId').value.trim() || '0';
    const reasonOption = document.querySelector('input[name="grantReasonOption"]:checked');
    const customReason = document.getElementById('grantReason').value.trim();
    const reasonDetailsEl = document.getElementById('grantReasonDetails');
    const reasonDetails = reasonDetailsEl ? reasonDetailsEl.value.trim() : '';
    let reason = '';
    if (reasonOption && reasonOption.value !== 'other') {
      const baseReason = reasonOption.value.trim() || 'Migration Check';
      reason = reasonDetails ? `${baseReason} - ${reasonDetails}` : baseReason;
    } else {
      reason = customReason;
    }
    const alsoImpersonate = !!(alsoImpersonateEl && alsoImpersonateEl.checked);
    const validity = '14';

    function grantButtonLabel() {
      return alsoImpersonateEl && alsoImpersonateEl.checked
        ? 'Grant Permission & Impersonate'
        : 'Grant Permission';
    }

    if (!impersonatorEmailId || !accountId || !reason) {
      errorEl.textContent = reasonOption && reasonOption.value === 'other'
        ? 'Please fill in Impersonator Email ID, Account ID, and a custom Reason.'
        : 'Please fill in Impersonator Email ID, Account ID, and Reason.';
      return;
    }

    if (!/^\d{6,9}$/.test(accountId)) {
      errorEl.textContent = 'Account ID must be 6–9 digits.';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = alsoImpersonate ? 'Granting & impersonating…' : 'Granting…';

    chrome.runtime.sendMessage({
      action: 'grantImpersonationPermission',
      data: {
        impersonatorEmailId,
        accountId,
        userId,
        permissionId,
        validity,
        reason,
      }
    }, function (response) {
      submitBtn.disabled = false;
      submitBtn.textContent = grantButtonLabel();

      if (chrome.runtime.lastError) {
        errorEl.textContent = 'Extension error: ' + chrome.runtime.lastError.message;
        return;
      }

      if (!response || !response.success) {
        errorEl.textContent = (response && response.error) || 'Failed to grant permission.';
        initGrantAccessTab();
        return;
      }

      const { result } = response;
      resultEl.style.display = 'block';

      let grantFailed = false;
      if (result.parsed) {
        resultEl.textContent = JSON.stringify(result.parsed, null, 2);
        if (result.parsed.success === false || result.parsed.error) {
          grantFailed = true;
          errorEl.textContent = result.parsed.error || result.parsed.message || 'Grant request returned an error.';
        }
      } else {
        resultEl.textContent = result.text || '(empty response)';
        if (!result.ok) {
          grantFailed = true;
          errorEl.textContent = 'Request failed with HTTP ' + result.status;
        }
      }

      initGrantAccessTab(true);

      if (!grantFailed && alsoImpersonate) {
        submitBtn.textContent = 'Opening impersonation…';
        VWoImpLoginData.switchAccount(accountId);
      }
    });
  });

  const grantAlsoImpersonate = document.getElementById('grantAlsoImpersonate');
  const grantAccessBtn = document.getElementById('grantAccessBtn');
  if (grantAlsoImpersonate && grantAccessBtn) {
    const syncGrantBtnLabel = () => {
      grantAccessBtn.textContent = grantAlsoImpersonate.checked
        ? 'Grant Permission & Impersonate'
        : 'Grant Permission';
    };
    grantAlsoImpersonate.addEventListener('change', syncGrantBtnLabel);
    syncGrantBtnLabel();
  }

  const grantReasonInput = document.getElementById('grantReason');
  const grantReasonDetails = document.getElementById('grantReasonDetails');
  const grantReasonRadios = document.querySelectorAll('input[name="grantReasonOption"]');
  function syncGrantReasonInput() {
    const selected = document.querySelector('input[name="grantReasonOption"]:checked');
    const isOther = !!(selected && selected.value === 'other');
    if (grantReasonInput) {
      grantReasonInput.style.display = isOther ? '' : 'none';
      grantReasonInput.required = isOther;
      if (isOther) grantReasonInput.focus();
    }
    if (grantReasonDetails) {
      grantReasonDetails.style.display = isOther ? 'none' : '';
      grantReasonDetails.required = false;
    }
  }
  grantReasonRadios.forEach((radio) => {
    radio.addEventListener('change', syncGrantReasonInput);
  });
  syncGrantReasonInput();
}

function convertToUTC() {
  try {
    const timezoneOffset = parseFloat(document.getElementById('timezoneSelect').value);
    const fromDateInput = document.getElementById('fromDate').value;
    const toDateInput = document.getElementById('toDate').value;

    if (!fromDateInput || !toDateInput) {
      alert('🚨 Please select both From and To dates. 🚨');
      return;
    }

    // Parse dates using native Date object
    const fromDateObj = new Date(fromDateInput);
    const toDateObj = new Date(toDateInput);

    if (isNaN(fromDateObj.getTime()) || isNaN(toDateObj.getTime())) {
      throw new Error('Invalid date format. Please use YYYY-MM-DD format.');
    }

    // Prevent "To Date" from being before "From Date"
    if (toDateObj < fromDateObj) {
      alert('🚨 To Date cannot be before From Date! 🚨');
      return;
    }

    // Set the time components
    fromDateObj.setHours(0, 0, 0, 0);
    toDateObj.setHours(23, 59, 59, 999);

    // Convert to UTC by subtracting the timezone offset
    const fromUTC = new Date(fromDateObj.getTime() - (timezoneOffset * 60 * 60 * 1000));
    const toUTC = new Date(toDateObj.getTime() - (timezoneOffset * 60 * 60 * 1000));

    // Format and display UTC results
    document.getElementById('utcFromTime').innerHTML = `UTC From: <strong>${formatDateTime(fromUTC)}</strong>`;
    document.getElementById('utcToTime').innerHTML = `UTC To: <strong>${formatDateTime(toUTC)}</strong>`;
    
    document.getElementById('luxonStatus').style.display = 'none';
  } catch (error) {
    console.error('Error converting timezone:', error);
    document.getElementById('luxonStatus').style.display = 'block';
    document.getElementById('luxonStatus').innerHTML = 
      `<p>Error during conversion: ${error.message}. Please try again.</p>`;
  }
}

function formatDateTime(date) {
  const pad = (num) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function getCurrentAccountIdFromPage() {
  const hashMatch = (window.location.hash || '').match(/accountId=([0-9]+)/);
  if (hashMatch) return hashMatch[1];
  const searchMatch = (window.location.search || '').match(/accountId=([0-9]+)/);
  if (searchMatch) return searchMatch[1];
  return String(VWoImpLoginData.currentAccountId || '').trim();
}

function openHashRouteForCurrentAccount(hashPath, label) {
  const resolveAndGo = (accountId) => {
    const id = String(accountId || '').trim();
    if (!/^\d+$/.test(id)) {
      console.warn(`VWO Impersonate: no account ID available for ${label || hashPath}`);
      return;
    }
    if (typeof closeModal === 'function') {
      try { closeModal(); } catch (_) {}
    }
    const dock = document.getElementById('vwoImpSideDock');
    if (dock) dock.classList.remove('vwo-open');
    const path = String(hashPath || '').replace(/^#\/?/, '');
    const url = `${getVwoBaseUrl()}#/${path}?accountId=${encodeURIComponent(id)}`;
    window.location.href = url;
  };

  const fromPage = getCurrentAccountIdFromPage();
  if (fromPage) {
    resolveAndGo(fromPage);
    return;
  }

  safeStorageAccess(() => {
    chrome.storage.local.get(['currentAccountId'], function (result) {
      resolveAndGo(result.currentAccountId);
    });
  });
}

function openIntegrationsForCurrentAccount() {
  openHashRouteForCurrentAccount('configuration/integrations', 'Integrations');
}

function openExperimentationForCurrentAccount() {
  openHashRouteForCurrentAccount('web-experimentation', 'Experimentation');
}

function openSideDock() {
  const dock = document.getElementById('vwoImpSideDock');
  if (dock) dock.classList.add('vwo-open');
}

function showCacheClearToast(message) {
  let toast = document.getElementById('vwoCacheClearToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'vwoCacheClearToast';
    toast.style.cssText = [
      'position:fixed',
      'top:16px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:2147483647',
      'background:#1b1038',
      'color:#fff',
      'padding:10px 16px',
      'border-radius:8px',
      'font:600 13px/1.3 system-ui,sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,.28)',
      'pointer-events:none'
    ].join(';');
    document.body.appendChild(toast);
  }
  toast.textContent = message;
}

async function clearPageCachesLocally() {
  try { localStorage.clear(); } catch (_) {}
  try { sessionStorage.clear(); } catch (_) {}

  try {
    if (window.caches && caches.keys) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch (_) {}

  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    }
  } catch (_) {}
}

function clearVwoCachesAndReload() {
  const confirmed = window.confirm(
    'Clear VWO/Wingify caches, cookies, and site data?\n\nThis will log you out of testapps and requires signing in again.'
  );
  if (!confirmed) return;

  if (typeof closeModal === 'function') {
    try { closeModal(); } catch (_) {}
  }
  const dock = document.getElementById('vwoImpSideDock');
  if (dock) dock.classList.remove('vwo-open');

  showCacheClearToast('Clearing VWO caches…');

  clearPageCachesLocally()
    .catch(() => {})
    .then(() => new Promise((resolve) => {
      if (!isExtensionContextValid()) {
        resolve({ success: false, error: 'Extension context invalid', reloaded: false });
        return;
      }
      // Background clears site data + hard-reloads this tab (bypassCache).
      // Do not rewrite the URL — SPA hash routes break with query cache-bust params.
      chrome.runtime.sendMessage(
        { action: 'clearVwoCaches', origin: window.location.origin, reload: true },
        (response) => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || '';
            // Tab reload closes the port — treat as reload already in progress
            if (/message port closed|asynchronous response/i.test(msg)) {
              resolve({ success: true, reloaded: true });
              return;
            }
            resolve({ success: false, error: msg, reloaded: false });
            return;
          }
          resolve(response || { success: false, error: 'No response', reloaded: false });
        }
      );
    }))
    .then((result) => {
      if (result && result.reloaded) {
        showCacheClearToast('Caches cleared — reloading…');
        return;
      }
      if (!result || !result.success) {
        console.warn('VWO Impersonate: cache clear failed', result && result.error);
        showCacheClearToast('Cache clear failed — reloading anyway…');
      } else {
        showCacheClearToast('Caches cleared — reloading…');
      }
      setTimeout(() => window.location.reload(), 250);
    });
}

function runDockQuickAction(key) {
  if (String(key) === '1') {
    openIntegrationsForCurrentAccount();
    return true;
  }
  if (String(key) === '2') {
    openExperimentationForCurrentAccount();
    return true;
  }
  if (String(key) === '3') {
    clearVwoCachesAndReload();
    return true;
  }
  return false;
}

// Add click event listener to the floating button
document.getElementById('floatingButton').addEventListener('click', function () {
  // Open the modal
  openModal();
});

const vwoQuickIntegrations = document.getElementById('vwoQuickIntegrations');
if (vwoQuickIntegrations) {
  vwoQuickIntegrations.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    openIntegrationsForCurrentAccount();
  });
}

const vwoQuickExperimentation = document.getElementById('vwoQuickExperimentation');
if (vwoQuickExperimentation) {
  vwoQuickExperimentation.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    openExperimentationForCurrentAccount();
  });
}

const vwoQuickClearCaches = document.getElementById('vwoQuickClearCaches');
if (vwoQuickClearCaches) {
  vwoQuickClearCaches.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    clearVwoCachesAndReload();
  });
}

// Function to handle messages from the background script
if (isExtensionContextValid()) {
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.action === 'changeXPathColor') {
    // changeColorOfXPath();
    showImpersonateStatus();
  } else if (message.action === 'defaultAccountSet') {
    if (message.defaultAccountId) {
      VWoImpLoginData.defaultAccountId = message.defaultAccountId;
    }
    updateImpersonateButtonsVisibility();
    showImpersonateStatus();
  } else if (message.action === 'openModal') {
    openModal();
    openSideDock();
    sendResponse({ success: true });
  }
});
} // end isExtensionContextValid

document.addEventListener('keydown', function (event) {
  // Check if the key combination matches the desired shortcut (e.g., Ctrl + Shift + K)
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === 'e') {
    openModal();
    openSideDock();
  } else if (event.altKey && event.key === 'd') {
    event.preventDefault();
    VWoImpLoginData.impersonateDefaultAccount();
  } else if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
    // 1/2/3 (or ⌥1/⌥2/⌥3) while modal or dock is open.
    // Skip only when typing in a field so account IDs can still be entered safely.
    const tag = (event.target && event.target.tagName) ? event.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || event.target.isContentEditable) {
      return;
    }
    const dock = document.getElementById('vwoImpSideDock');
    const modal = document.getElementById('vwoImpersonateDebugger');
    const dockOpen = dock && dock.classList.contains('vwo-open');
    const modalOpen = modal && modal.style.display === 'block';
    if ((dockOpen || modalOpen) && runDockQuickAction(event.key)) {
      event.preventDefault();
    }
  }
});

// Create the impersonate button
function createImpersonateButton() {
  const panel = document.getElementById('vwoImpPanel');
  if (!panel) return;
  
  // Check if buttons already exist to prevent duplicates
  if (document.getElementById('vwoExitImpersonateBtn') || document.getElementById('vwoDefaultImpersonateBtn')) {
    return;
  }
  
  // Create exit impersonate button
  const exitButton = document.createElement('button');
  exitButton.textContent = 'Exit Impersonation';
  exitButton.id = 'vwoExitImpersonateBtn';
  exitButton.addEventListener('click', VWoImpLoginData.exitImpersonate);
  exitButton.style.display = 'none';

  // Create default impersonate button
  const defaultImpersonateButton = document.createElement('button');
  defaultImpersonateButton.textContent = 'Use Default Account';
  defaultImpersonateButton.id = 'vwoDefaultImpersonateBtn';
  defaultImpersonateButton.addEventListener('click', VWoImpLoginData.impersonateDefaultAccount);
  defaultImpersonateButton.style.display = 'none';

  panel.appendChild(exitButton);
  panel.appendChild(defaultImpersonateButton);
  
  // Set initial visibility
  updateImpersonateButtonsVisibility();
}

// Function to update impersonate button visibility
function updateImpersonateButtonsVisibility() {
  const exitButton = document.getElementById('vwoExitImpersonateBtn');
  const defaultImpersonateButton = document.getElementById('vwoDefaultImpersonateBtn');
  
  if (!exitButton || !defaultImpersonateButton) return;
  
  chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
    const defaultAccountId = String(result.defaultAccountId || '');
    const originalAccountId = String(result.originalAccountId || '');
    const currentAccountId = String(result.currentAccountId || '');
    
    if (currentAccountId && originalAccountId && 
        currentAccountId !== originalAccountId && 
        originalAccountId !== "undefined" && 
        currentAccountId !== "undefined") {
      exitButton.style.display = 'inline-block';
    } else {
      exitButton.style.display = 'none';
    }
    
    if (currentAccountId && defaultAccountId && 
        currentAccountId !== defaultAccountId && 
        defaultAccountId !== "undefined" && 
        currentAccountId !== "undefined") {
      defaultImpersonateButton.style.display = 'inline-block';
    } else {
      defaultImpersonateButton.style.display = 'none';
    }
  });
}

// Exit flow uses background.js for logout + SSO
function performSSOLogin(email, accountId, impersonateLoader) {
  chrome.runtime.sendMessage({
    action: 'exitImpersonate',
    email,
    accountId,
    authBaseUrl: getAuthBaseUrl()
  }, function (response) {
    if (response && response.success && response.redirectUrl) {
      updateAccountSettings(accountId);
      window.location.href = response.redirectUrl;
      return;
    }
    if (impersonateLoader) impersonateLoader.hideLoader();
    VWoImpLoginData.displayErrorMessage(
      'Exit Impersonation Failed',
      (response && response.error) || 'SSO login failed.'
    );
  });
}

// Get account IDs as strings for comparison
function getAccountIdString(id) {
  if (id === undefined || id === null) return '';
  return String(id).trim();
}

// Check if user is impersonating an account
function isImpersonating(callback) {
  chrome.storage.local.get(['defaultAccountId', 'originalAccountId', 'currentAccountId'], function(result) {
    const defaultAccountId = getAccountIdString(result.defaultAccountId);
    const originalAccountId = getAccountIdString(result.originalAccountId);
    const currentAccountId = getAccountIdString(result.currentAccountId);
    
    // If we don't have valid account IDs yet, return false
    if (!currentAccountId || !defaultAccountId) {
      callback(false);
      return;
    }
    
    // User is impersonating if current account is different from default
    const isImpersonating = currentAccountId !== defaultAccountId && 
                           currentAccountId !== originalAccountId &&
                           defaultAccountId !== "undefined" && 
                           originalAccountId !== "undefined" &&
                           currentAccountId !== "undefined" &&
                           defaultAccountId !== "" &&
                           originalAccountId !== "";
    
    callback(isImpersonating);
  });
}

// Add or remove hide class
function toggleElementVisibility(element, shouldHide) {
  if (!element) return;
  
  if (shouldHide) {
    element.classList.add('hide');
  } else {
    element.classList.remove('hide');
  }
}

// Hide impersonation UI elements
function hideImpersonationElements() {
  let elements = document.querySelectorAll(".floatingImpersonatedDisplayBar");
  if (elements && elements.length > 0) {
    elements.forEach(element => {
      element.classList.add('hide');
    });
  }
  const dock = document.getElementById('vwoImpSideDock');
  if (dock) dock.classList.remove('vwo-impersonating');
}

// Show impersonation UI elements
function showImpersonationElements() {
  let elements = document.querySelectorAll(".floatingImpersonatedDisplayBar");
  if (elements && elements.length > 0) {
    elements.forEach(element => {
      element.classList.remove('hide');
    });
  }
  const dock = document.getElementById('vwoImpSideDock');
  if (dock) dock.classList.add('vwo-impersonating');
}

// Function to check current account ID from localStorage
function checkCurrentAccountFromStorage() {
  safeStorageAccess(() => {
    chrome.storage.local.get(['currentAccountId', 'defaultAccountId', 'originalAccountId'], function(result) {
      if (chrome.runtime.lastError) {
        console.warn('Chrome storage error:', chrome.runtime.lastError);
        return;
      }
    });
  });
}

// Call the function to check current account
checkCurrentAccountFromStorage();