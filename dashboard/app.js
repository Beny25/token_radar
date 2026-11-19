// Token Launch Radar — dashboard.
// Renders the ranked board from window.RADAR (loaded from ../data.js).
// Plain browser JavaScript: one IIFE, no framework, no imports, no network.
(function () {
  'use strict';

  var DATA = (typeof window !== 'undefined' && window.RADAR) ? window.RADAR : null;
  if (!DATA) {
    return;
  }

  var state = {
    q: '',
    category: 'all',
    chain: 'all',
    watchlistOnly: false,
    tab: 'pre-token',
    sort: 'implied',
    dir: -1,
    selected: null
  };

  var usdFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0
  });

  // ---------------------------------------------------------------------------
  // Formatters and the recompute check
  // ---------------------------------------------------------------------------

  // Dollar amounts: billions, millions, thousands, then plain dollars.
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) {
      return 'n/a';
    }
    var magnitude = Math.abs(n);
    if (magnitude >= 1e9) {
      return '$' + (n / 1e9).toFixed(2) + 'B';
    }
    if (magnitude >= 1e6) {
      return '$' + (n / 1e6).toFixed(1) + 'M';
    }
    if (magnitude >= 1e3) {
      return '$' + Math.round(n / 1e3) + 'K';
    }
    return usdFormatter.format(n);
  }

  // Signed percentage with two decimals; zero gets no plus sign.
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) {
      return 'n/a';
    }
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  // Age in years once it reaches a year, otherwise whole days.
  function fmtAge(days) {
    if (days === null || days === undefined) {
      return 'unknown';
    }
    if (days >= 365) {
      return (days / 365).toFixed(1) + 'y';
    }
    return Math.max(0, Math.round(days)) + 'd';
  }

  // Recomputes a row's implied value from its snapshot figures, using the same
  // formula as the model. The detail drawer compares this with the board.
  function impliedOf(row, model) {
    var growth = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    growth = Math.min(model.growth_cap, Math.max(model.growth_floor, growth));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor +
      (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * growthMult * maturity));
  }

  // The growth multiplier alone, for the model breakdown.
  function growthMultOf(row, model) {
    var growth = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    growth = Math.min(model.growth_cap, Math.max(model.growth_floor, growth));
    return 1 + (growth / 100) * model.growth_weight;
  }

  // The maturity multiplier alone, for the model breakdown.
  function maturityMultOf(row, model) {
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    return model.maturity_floor +
      (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  }

  // ---------------------------------------------------------------------------
  // DOM helper
  // ---------------------------------------------------------------------------

  // Builds an element: attrs set class, text, html, value, checked, event
  // handlers (on*), or plain attributes; the rest are children.
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var key in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, key)) {
          continue;
        }
        var value = attrs[key];
        if (key === 'class') {
          node.className = value;
        } else if (key === 'text') {
          node.textContent = value;
        } else if (key === 'html') {
          node.innerHTML = value;
        } else if (key === 'value') {
          node.value = value;
        } else if (key === 'checked') {
          node.checked = !!value;
        } else if (key.indexOf('on') === 0 && typeof value === 'function') {
          node[key] = value;
        } else {
          node.setAttribute(key, value);
        }
      }
    }
    function add(child) {
      if (child === null || child === undefined || child === false) {
        return;
      }
      if (Array.isArray(child)) {
        for (var k = 0; k < child.length; k++) {
          add(child[k]);
        }
        return;
      }
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
        return;
      }
      node.appendChild(child);
    }
    for (var i = 2; i < arguments.length; i++) {
      add(arguments[i]);
    }
    return node;
  }

  // ---------------------------------------------------------------------------
  // Farm plan (same wording as the board: the drawer generates this live)
  // ---------------------------------------------------------------------------

  // Estimated gas for one ordinary transaction, by chain. Estimates, never
  // quotes; chains are stored lowercase.
  var GAS_TIERS = [
    { price: '$0.01', chains: ['solana'] },
    { price: '$0.02', chains: ['sui', 'aptos', 'sei', 'injective', 'near'] },
    { price: '$0.05', chains: ['hyperliquid', 'polygon', 'mode'] },
    { price: '$0.10', chains: ['gnosis', 'fantom', 'cronos', 'mantle', 'fraxtal', 'berachain'] },
    { price: '$0.20', chains: ['bsc', 'linea', 'scroll', 'blast'] },
    { price: '$0.30', chains: ['arbitrum', 'optimism', 'avalanche', 'zksync'] },
    { price: '$0.50', chains: ['base', 'tron'] },
    { price: '$8', chains: ['ethereum'] }
  ];

  var CHAIN_GAS = {};
  for (var ti = 0; ti < GAS_TIERS.length; ti++) {
    var tier = GAS_TIERS[ti];
    for (var ci = 0; ci < tier.chains.length; ci++) {
      CHAIN_GAS[tier.chains[ci]] = tier.price;
    }
  }

  // The chain a plan runs on: the protocol's first listed chain, or a fallback.
  function chainOf(p) {
    if (p.chains && p.chains.length > 0) {
      return p.chains[0];
    }
    return 'its main chain';
  }

  // Gas estimate for one transaction on a chain; unknown chains cost $1.
  function gasFor(chain) {
    var price = CHAIN_GAS[String(chain).toLowerCase()];
    return price === undefined ? '$1' : price;
  }

  // The capital one farm position needs, from the protocol's own TVL.
  function capitalFor(p) {
    if (p.tvl_usd >= 5000000000) {
      return 250;
    }
    if (p.tvl_usd >= 1000000000) {
      return 150;
    }
    if (p.tvl_usd >= 100000000) {
      return 100;
    }
    return 50;
  }

  // How long to hold, from the protocol's age in days.
  function holdDaysFor(age) {
    if (age === null || age === undefined) {
      return 30;
    }
    if (age < 180) {
      return 60;
    }
    if (age < 365) {
      return 45;
    }
    return 30;
  }

  // The first action of the farm plan. The category is tested in a fixed order
  // and the first match wins.
  function actionFor(p, capital, chain) {
    var cat = (p.category || '').toLowerCase();
    var name = p.name;
    if (cat.indexOf('lend') >= 0 || cat.indexOf('cdp') >= 0 || cat.indexOf('collateral') >= 0) {
      return 'Lend $' + capital + ' of USDC through ' + name + ' on ' + chain + ' and keep the loan position open.';
    }
    if (cat.indexOf('dex') >= 0 || cat.indexOf('yield') >= 0 || cat.indexOf('leveraged farm') >= 0 || cat.indexOf('farm') >= 0) {
      return 'Add $' + capital + ' of liquidity to ' + name + '\'s main pool on ' + chain + ' and leave the position open.';
    }
    if (cat.indexOf('bridge') >= 0) {
      return 'Bridge $' + capital + ' of USDC over to ' + chain + ' with ' + name + ', then put the bridged funds to work inside its app.';
    }
    if (cat.indexOf('staking') >= 0 || cat.indexOf('restak') >= 0) {
      return 'Stake $' + capital + ' of the chain\'s staking asset through ' + name + ' and hold on to the receipt.';
    }
    if (cat.indexOf('perpetual') >= 0 || cat.indexOf('derivative') >= 0 || cat.indexOf('option') >= 0) {
      return 'Post $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge against it.';
    }
    if (cat.indexOf('prediction') >= 0) {
      return 'Fund ' + name + ' with $' + capital + ' and take one position on a market there.';
    }
    if (cat.indexOf('curator') >= 0 || cat.indexOf('allocator') >= 0) {
      return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares you receive.';
    }
    if (cat.indexOf('stable') >= 0) {
      return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    }
    if (cat.indexOf('rwa') >= 0) {
      return 'Mint $' + capital + ' of the protocol\'s yield-bearing asset on ' + chain + ' and hold it.';
    }
    if (cat.indexOf('insurance') >= 0) {
      return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy in the wallet.';
    }
    if (cat.indexOf('launchpad') >= 0) {
      return 'Join one allocation round on ' + name + ' with $' + capital + ' and hold the allocation you get.';
    }
    if (cat.indexOf('payment') >= 0) {
      return 'Route $' + capital + ' of payments through ' + name + ' on ' + chain + ' and keep the receipts.';
    }
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }

  // The second action: a different, concrete use of the same protocol on the
  // same chain, so the plan records two real interactions.
  function secondActionFor(p, capital, chain, gas) {
    var cat = (p.category || '').toLowerCase();
    var name = p.name;
    var second = Math.max(10, Math.round(capital / 5));
    if (cat.indexOf('lend') >= 0 || cat.indexOf('cdp') >= 0 || cat.indexOf('collateral') >= 0) {
      return {
        text: 'Borrow $' + second + ' of USDC against the collateral you supplied on ' + name + ', then pay it back a week later so the position shows borrowing as well as lending.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the borrow and the repay',
        time: '10 minutes, then a week to repay'
      };
    }
    if (cat.indexOf('dex') >= 0 || cat.indexOf('yield') >= 0 || cat.indexOf('leveraged farm') >= 0 || cat.indexOf('farm') >= 0) {
      return {
        text: 'Swap $' + second + ' through ' + name + '\'s main pool on ' + chain + ' and put what comes out back into the same liquidity position.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the swap',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('bridge') >= 0) {
      return {
        text: 'Bridge $' + second + ' back through ' + name + ' to the chain you started on, so the round trip is recorded on both ends.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the return bridge',
        time: '15 minutes'
      };
    }
    if (cat.indexOf('staking') >= 0 || cat.indexOf('restak') >= 0) {
      return {
        text: 'Delegate another $' + second + ' through ' + name + ' to a second validator or operator on ' + chain + ' and keep both receipts.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the delegation',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('perpetual') >= 0 || cat.indexOf('derivative') >= 0 || cat.indexOf('option') >= 0) {
      return {
        text: 'Close the hedge on ' + name + ' and open a second small position the other way on ' + chain + ', leaving the margin in the account.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the two trades',
        time: '15 minutes'
      };
    }
    if (cat.indexOf('prediction') >= 0) {
      return {
        text: 'Take a second $' + second + ' position on a different ' + name + ' market, so the account ends up with two settled outcomes.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the position',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('curator') >= 0 || cat.indexOf('allocator') >= 0) {
      return {
        text: 'Put $' + second + ' into a second ' + name + ' vault on ' + chain + ' that runs a different strategy, and keep both sets of shares.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the deposit',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('stable') >= 0) {
      return {
        text: 'Redeem $' + second + ' of the stable asset back through ' + name + ' on ' + chain + ', then mint it again, so both directions are on record.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the redeem and the mint',
        time: '15 minutes'
      };
    }
    if (cat.indexOf('rwa') >= 0) {
      return {
        text: 'Sell $' + second + ' of the yield asset on ' + chain + ' and buy it back through ' + name + ', keeping the size of the position the same.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the two trades',
        time: '15 minutes'
      };
    }
    if (cat.indexOf('insurance') >= 0) {
      return {
        text: 'Buy a second $' + second + ' cover from ' + name + ' on ' + chain + ' against a different risk, and keep both policies in the same wallet.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the cover',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('launchpad') >= 0) {
      return {
        text: 'Stake $' + second + ' in ' + name + '\'s allocation pool on ' + chain + ' to lift your tier for the next round.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the stake',
        time: '10 minutes'
      };
    }
    if (cat.indexOf('payment') >= 0) {
      return {
        text: 'Send a second $' + second + ' payment through ' + name + ' on ' + chain + ' to another address you control, and keep both receipts.',
        cost: 'about ' + gas + ' of gas on ' + chain + ' for the payment',
        time: '10 minutes'
      };
    }
    return {
      text: 'Make a second $' + second + ' deposit into ' + name + ' on ' + chain + ' a week after the first, so the activity stretches across two weeks.',
      cost: 'about ' + gas + ' of gas on ' + chain + ' for the deposit',
      time: '10 minutes'
    };
  }

  // Renders one farm step as a single sentence with its cost and time attached.
  function stepText(step) {
    var out = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (out.length > 600) {
      out = out.slice(0, 596) + '...';
    }
    if (out.length < 20) {
      out += ' Hold the position and check the protocol\'s own page.';
    }
    return out;
  }

  // The six-step farm plan for one board row, as rendered strings.
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = gasFor(chain);
    var steps = [
      {
        text: 'Set up a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
        cost: 'under $3 of gas for the first transaction',
        time: '5 minutes'
      },
      {
        text: actionFor(p, capital, chain),
        cost: '$' + capital + ' of capital and about ' + gas + ' of gas on ' + chain,
        time: '15 minutes to set up'
      },
      secondActionFor(p, capital, chain, gas),
      {
        text: 'Hold the position for at least ' + hold + ' days so the activity lands in more than one snapshot.',
        cost: 'the $' + capital + ' stays in the position',
        time: hold + ' days'
      },
      {
        text: 'Before you withdraw, open ' + p.name + '\'s own points or rewards page, check the balance there, and claim only through the link that page publishes.',
        cost: 'no fee to check, and never pay to claim',
        time: '10 minutes'
      },
      {
        text: 'Write the wallet, the dates and every transaction into a farm log, so you can repeat the position or unwind it later.',
        cost: 'nothing but the log',
        time: '5 minutes'
      }
    ];
    var out = [];
    for (var i = 0; i < steps.length; i++) {
      out.push(stepText(steps[i]));
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // State in the URL hash, filtering, sorting
  // ---------------------------------------------------------------------------

  // Reads the view state back out of the URL hash (q, p, category, chain, wl, tab).
  function readHash() {
    var raw = window.location.hash || '';
    if (raw.charAt(0) === '#') {
      raw = raw.slice(1);
    }
    if (!raw) {
      return;
    }
    var parts = raw.split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      if (kv.length < 2) {
        continue;
      }
      var key = decodeURIComponent(kv[0]);
      var value = decodeURIComponent(kv.slice(1).join('='));
      if (key === 'q') {
        state.q = value;
      } else if (key === 'p') {
        state.selected = value || null;
      } else if (key === 'category') {
        state.category = value;
      } else if (key === 'chain') {
        state.chain = value;
      } else if (key === 'wl') {
        state.watchlistOnly = value === '1' || value === 'true';
      } else if (key === 'tab') {
        state.tab = value === 'live' ? 'live' : 'pre-token';
      }
    }
  }

  // Writes the view state into the URL hash without reloading the page.
  function writeHash() {
    var parts = [];
    if (state.q) {
      parts.push('q=' + encodeURIComponent(state.q));
    }
    if (state.selected) {
      parts.push('p=' + encodeURIComponent(state.selected));
    }
    if (state.category && state.category !== 'all') {
      parts.push('category=' + encodeURIComponent(state.category));
    }
    if (state.chain && state.chain !== 'all') {
      parts.push('chain=' + encodeURIComponent(state.chain));
    }
    if (state.watchlistOnly) {
      parts.push('wl=1');
    }
    if (state.tab && state.tab !== 'pre-token') {
      parts.push('tab=' + encodeURIComponent(state.tab));
    }
    var hash = parts.length > 0 ? '#' + parts.join('&') : '';
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', hash || window.location.pathname + window.location.search);
    } else {
      window.location.hash = hash;
    }
  }

  // One row against the search, category, and chain filters.
  function matchesFilters(row) {
    if (state.q) {
      var q = state.q.toLowerCase();
      var hay = (row.name + ' ' + row.slug + ' ' + (row.category || '') + ' ' + row.chains.join(' ')).toLowerCase();
      if (hay.indexOf(q) < 0) {
        return false;
      }
    }
    if (state.category !== 'all' && (row.category || '') !== state.category) {
      return false;
    }
    if (state.chain !== 'all' && row.chains.indexOf(state.chain) < 0) {
      return false;
    }
    return true;
  }

  // The pre-token board rows for the current state.
  function rows() {
    var out = [];
    for (var i = 0; i < DATA.rows.length; i++) {
      var row = DATA.rows[i];
      if (state.watchlistOnly && !row.watchlist) {
        continue;
      }
      if (!matchesFilters(row)) {
        continue;
      }
      out.push(row);
    }
    return out;
  }

  // The live-token rows for the current state (search, category, chain only).
  function liveFiltered() {
    var out = [];
    for (var i = 0; i < DATA.live.length; i++) {
      var row = DATA.live[i];
      if (!matchesFilters(row)) {
        continue;
      }
      out.push(row);
    }
    return out;
  }

  // The value one sort key reads off a row; missing figures sort last.
  function sortValue(row, key) {
    if (key === 'rank') {
      return row.rank;
    }
    if (key === 'name') {
      return row.name;
    }
    if (key === 'tvl') {
      return row.tvl_usd;
    }
    if (key === 'growth') {
      return (row.change_7d === null || row.change_7d === undefined) ? -Infinity : row.change_7d;
    }
    if (key === 'age') {
      return (row.age_days === null || row.age_days === undefined) ? -Infinity : row.age_days;
    }
    return row.implied_value_usd;
  }

  // Sorts a row list by the chosen key and direction; ties break by slug.
  function sortedRows(list) {
    var key = state.sort;
    var dir = state.dir;
    var copy = list.slice();
    copy.sort(function (a, b) {
      var va = sortValue(a, key);
      var vb = sortValue(b, key);
      if (va !== vb) {
        return (va < vb ? -1 : 1) * dir;
      }
      if (a.slug < b.slug) return -1;
      if (a.slug > b.slug) return 1;
      return 0;
    });
    return copy;
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function header() {
    return el('header', { class: 'radar-header' },
      el('h1', { text: 'Token Launch Radar' }),
      el('p', { class: 'radar-source', text: 'Snapshot as of ' + DATA.as_of + ' · ' + DATA.source })
    );
  }

  function lede() {
    var top = DATA.rows.length > 0 ? DATA.rows[0] : null;
    var topText = top ? fmtUsd(top.implied_value_usd) + ' (' + top.name + ')' : 'n/a';
    return el('section', { class: 'radar-lede' },
      el('p', { text: DATA.board_size + ' pre-token protocols ranked · ' + DATA.watchlist_size + ' on the watchlist · ' + DATA.early_size + ' below the watchlist floor · top implied value ' + topText + ' · ' + DATA.live_size + ' live tokens set aside' }),
      el('p', { class: 'radar-multiple', text: 'Global multiple ' + DATA.global_multiple.toFixed(2) + '× · model ' + DATA.model_version })
    );
  }

  // A dropdown filter: an "all" option plus one per value, wired to re-render.
  function filterSelect(id, label, allLabel, values, current, onPick) {
    var select = el('select', { id: id, 'aria-label': label });
    select.appendChild(el('option', { value: 'all', text: allLabel }));
    for (var i = 0; i < values.length; i++) {
      select.appendChild(el('option', { value: values[i], text: values[i] }));
    }
    select.value = current;
    select.addEventListener('change', function () {
      onPick(select.value);
    });
    return select;
  }

  function controls() {
    var catSet = {};
    var chainSet = {};
    var sources = [DATA.rows, DATA.live];
    for (var s = 0; s < sources.length; s++) {
      for (var i = 0; i < sources[s].length; i++) {
        var row = sources[s][i];
        if (row.category) {
          catSet[row.category] = true;
        }
        for (var j = 0; j < row.chains.length; j++) {
          chainSet[row.chains[j]] = true;
        }
      }
    }
    var categories = Object.keys(catSet).sort();
    var chains = Object.keys(chainSet).sort();

    var search = el('input', { id: 'radar-search', type: 'search', placeholder: 'Search name, slug, category, chain…', value: state.q });
    search.addEventListener('input', function () {
      state.q = search.value;
      writeHash();
      render();
    });

    var catSelect = filterSelect('radar-category', 'Category', 'All categories', categories, state.category, function (value) {
      state.category = value;
      writeHash();
      render();
    });

    var chainSelect = filterSelect('radar-chain', 'Chain', 'All chains', chains, state.chain, function (value) {
      state.chain = value;
      writeHash();
      render();
    });

    var wlBox = el('input', { type: 'checkbox', checked: state.watchlistOnly });
    wlBox.addEventListener('change', function () {
      state.watchlistOnly = wlBox.checked;
      writeHash();
      render();
    });
    var wlLabel = el('label', { class: 'radar-watchlist' }, wlBox, ' Watchlist only');

    var preTab = el('button', { type: 'button', class: state.tab === 'pre-token' ? 'radar-tab active' : 'radar-tab', text: 'Pre-token (' + DATA.board_size + ')' });
    preTab.addEventListener('click', function () {
      state.tab = 'pre-token';
      writeHash();
      render();
    });
    var liveTab = el('button', { type: 'button', class: state.tab === 'live' ? 'radar-tab active' : 'radar-tab', text: 'Live tokens (' + DATA.live_size + ')' });
    liveTab.addEventListener('click', function () {
      state.tab = 'live';
      writeHash();
      render();
    });

    return el('div', { class: 'radar-controls' },
      search, catSelect, chainSelect, wlLabel,
      el('div', { class: 'radar-tabs' }, preTab, liveTab)
    );
  }

  // A clickable column header; clicking again flips the direction.
  function sortHeader(key, label) {
    var indicator = '';
    if (state.sort === key) {
      indicator = state.dir === -1 ? ' ▼' : ' ▲';
    }
    var th = el('th', { text: label + indicator });
    th.addEventListener('click', function () {
      if (state.sort === key) {
        state.dir = -state.dir;
      } else {
        state.sort = key;
        state.dir = (key === 'rank' || key === 'name') ? 1 : -1;
      }
      render();
    });
    return th;
  }

  function boardTable() {
    var list = sortedRows(rows());
    var scale = DATA.rows.length > 0 ? DATA.rows[0].implied_value_usd : 1;
    var head = el('tr', {},
      sortHeader('rank', 'Rank'),
      sortHeader('name', 'Protocol'),
      sortHeader('tvl', 'TVL'),
      sortHeader('growth', '7d'),
      sortHeader('age', 'Age'),
      sortHeader('implied', 'Implied value'),
      el('th', { text: 'Status' })
    );
    var body = el('tbody');
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      var tr = el('tr', { class: 'radar-row', 'data-slug': row.slug });
      tr.addEventListener('click', function () {
        openDetail(this.getAttribute('data-slug'));
      });
      var pct = Math.max(0, Math.min(100, (row.implied_value_usd / scale) * 100));
      var bar = el('div', { class: 'radar-bar' },
        el('div', { class: 'radar-bar-fill', style: 'width: ' + pct.toFixed(1) + '%' }));
      var nameCell = el('td', {},
        el('span', { class: 'radar-name', text: row.name }),
        row.watchlist ? el('span', { class: 'radar-wl', text: ' WL' }) : null,
        el('div', { class: 'radar-slug', text: row.slug })
      );
      tr.appendChild(el('td', { text: String(row.rank) }));
      tr.appendChild(nameCell);
      tr.appendChild(el('td', { text: fmtUsd(row.tvl_usd) }));
      tr.appendChild(el('td', { text: fmtPct(row.change_7d) }));
      tr.appendChild(el('td', { text: fmtAge(row.age_days) }));
      tr.appendChild(el('td', {}, el('div', { text: fmtUsd(row.implied_value_usd) }), bar));
      tr.appendChild(el('td', { text: 'Pre-token' }));
      body.appendChild(tr);
    }
    var table = el('table', { class: 'radar-board' }, el('thead', {}, head), body);
    var count = el('p', { class: 'radar-count', text: list.length + ' of ' + DATA.board_size + ' rows' });
    return el('section', { class: 'radar-board-wrap' }, count, table);
  }

  function liveTable() {
    var list = liveFiltered();
    var head = el('tr', {},
      el('th', { text: 'Protocol' }),
      el('th', { text: 'Category' }),
      el('th', { text: 'TVL' }),
      el('th', { text: 'Market cap' }),
      el('th', { text: '7d' })
    );
    var body = el('tbody');
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      body.appendChild(el('tr', {},
        el('td', {}, el('span', { text: row.name }), el('div', { class: 'radar-slug', text: row.slug })),
        el('td', { text: row.category || '—' }),
        el('td', { text: fmtUsd(row.tvl_usd) }),
        el('td', { text: fmtUsd(row.mcap_usd) }),
        el('td', { text: fmtPct(row.change_7d) })
      ));
    }
    var table = el('table', { class: 'radar-live' }, el('thead', {}, head), body);
    var count = el('p', { class: 'radar-count', text: list.length + ' of ' + DATA.live_size + ' live tokens' });
    return el('section', { class: 'radar-live-wrap' }, count, table);
  }

  function modelPanel() {
    var model = DATA.model;
    var formula = 'Implied value = TVL × category multiple × growth multiplier × maturity multiplier. ' +
      'Growth multiplier = 1 + (7d change clamped to [' + model.growth_floor + ', ' + model.growth_cap + ']) / 100 × ' + model.growth_weight + '. ' +
      'Maturity multiplier = ' + model.maturity_floor + ' + (age capped at ' + model.maturity_days + ' days / ' + model.maturity_days + ') × ' + model.maturity_range + '. ' +
      'Category multiple = median market-cap / TVL of trading protocols in the category (at least ' + model.min_samples + ' samples), otherwise the global median, clamped to [' + model.multiple_floor + ', ' + model.multiple_cap + '].';
    var head = el('tr', {},
      el('th', { text: 'Category' }),
      el('th', { text: 'Multiple' }),
      el('th', { text: 'Samples' }),
      el('th', { text: 'Fallback' })
    );
    var body = el('tbody');
    for (var i = 0; i < DATA.comparables.length; i++) {
      var c = DATA.comparables[i];
      body.appendChild(el('tr', {},
        el('td', { text: c.category }),
        el('td', { text: c.multiple.toFixed(4) }),
        el('td', { text: String(c.samples) }),
        el('td', { text: c.fallback ? 'yes' : 'no' })
      ));
    }
    var table = el('table', { class: 'radar-comparables' }, el('thead', {}, head), body);
    return el('section', { class: 'radar-model' },
      el('h2', { text: 'How the model works' }),
      el('p', { text: formula }),
      table,
      el('p', { class: 'radar-disclaimer', text: 'This model is an estimate, not a price and not a promise. Implied values come only from the snapshot figures; they are not a forecast of any token launch or valuation.' })
    );
  }

  // The per-protocol detail drawer: model breakdown, recompute check, farm plan.
  function detailDrawer() {
    if (!state.selected) {
      return null;
    }
    var row = null;
    for (var i = 0; i < DATA.rows.length; i++) {
      if (DATA.rows[i].slug === state.selected) {
        row = DATA.rows[i];
        break;
      }
    }
    if (!row) {
      return null;
    }
    var model = DATA.model;
    var recomputed = impliedOf(row, model);
    var matches = recomputed === row.implied_value_usd;
    var check = matches
      ? 'Recomputed implied value matches the board (' + fmtUsd(recomputed) + ').'
      : 'The data would be stale — the recomputed value (' + fmtUsd(recomputed) + ') does not match the board (' + fmtUsd(row.implied_value_usd) + ').';
    var closeBtn = el('button', { type: 'button', class: 'radar-close', text: 'Close' });
    closeBtn.addEventListener('click', function () {
      state.selected = null;
      writeHash();
      render();
    });
    var plan = farmSteps(row);
    var planList = el('ol', { class: 'radar-plan' });
    for (var s = 0; s < plan.length; s++) {
      planList.appendChild(el('li', { text: plan[s] }));
    }
    return el('section', { class: 'radar-detail' },
      el('h2', { text: row.name }),
      el('p', { class: 'radar-detail-sub', text: (row.category || 'Uncategorised') + ' · ' + row.chains.join(', ') + ' · rank #' + row.rank }),
      el('dl', { class: 'radar-breakdown' },
        el('div', {}, el('dt', { text: 'TVL' }), el('dd', { text: fmtUsd(row.tvl_usd) })),
        el('div', {}, el('dt', { text: '7d change' }), el('dd', { text: fmtPct(row.change_7d) })),
        el('div', {}, el('dt', { text: 'Age' }), el('dd', { text: fmtAge(row.age_days) })),
        el('div', {}, el('dt', { text: 'Category multiple' }), el('dd', { text: row.category_multiple.toFixed(4) + (row.category_fallback ? ' (global fallback)' : ' (' + row.category_samples + ' samples)') })),
        el('div', {}, el('dt', { text: 'Growth multiplier' }), el('dd', { text: growthMultOf(row, model).toFixed(4) })),
        el('div', {}, el('dt', { text: 'Maturity multiplier' }), el('dd', { text: maturityMultOf(row, model).toFixed(4) })),
        el('div', {}, el('dt', { text: 'Implied value' }), el('dd', { text: fmtUsd(row.implied_value_usd) }))
      ),
      el('p', { class: matches ? 'radar-recompute ok' : 'radar-recompute stale', text: check }),
      el('h3', { text: 'Farm plan' }),
      planList,
      closeBtn
    );
  }

  // Opens the detail drawer for one protocol.
  function openDetail(slug) {
    state.selected = slug;
    writeHash();
    render();
  }

  // Rebuilds the whole page into #board, keeping the search caret where it was.
  function render() {
    var root = document.getElementById('board');
    if (!root) {
      return;
    }
    var activeId = document.activeElement ? document.activeElement.id : null;
    var caret = 0;
    if (activeId === 'radar-search') {
      var prev = document.getElementById('radar-search');
      if (prev) {
        try {
          caret = prev.selectionStart || prev.value.length;
        } catch (e) {
          caret = prev.value.length;
        }
      }
    }
    while (root.firstChild) {
      root.removeChild(root.firstChild);
    }
    root.appendChild(header());
    root.appendChild(lede());
    root.appendChild(controls());
    if (state.tab === 'live') {
      root.appendChild(liveTable());
    } else {
      root.appendChild(boardTable());
    }
    root.appendChild(modelPanel());
    var drawer = detailDrawer();
    if (drawer) {
      root.appendChild(drawer);
    }
    if (activeId === 'radar-search') {
      var input = document.getElementById('radar-search');
      if (input) {
        input.focus();
        var pos = caret;
        if (pos > input.value.length) {
          pos = input.value.length;
        }
        try {
          input.setSelectionRange(pos, pos);
        } catch (e) {
          /* caret restore is best-effort */
        }
      }
    }
  }

  readHash();
  render();
  if (window.addEventListener) {
    window.addEventListener('hashchange', function () {
      readHash();
      render();
    });
  }
})();
