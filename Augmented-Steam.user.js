// ==UserScript==
// @name         Augmented Steam
// @namespace    steam.store.userscripts
// @version      1.1.2
// @description  为 Steam 商品页和愿望单添加按区比价、历史低价，并提供游戏资料、备注、账户状态高亮和进阶搜索筛选。
// @match        https://store.steampowered.com/*
// @run-at       document-idle
// @inject-into  content
// @noframes
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.augmentedsteam.com
// ==/UserScript==

(() => {
    'use strict';

    const path = location.pathname;
    if (/^\/(?:agecheck|login|join|checkout|account|api|dynamicstore)(?:\/|$)/i.test(path)) return;
    const isWishlist = /^\/+wishlist(?:\/|$)/i.test(path);

    function readJSON(text) {
        try {
            return JSON.parse(text ?? 'null');
        } catch {
            return null;
        }
    }

    const configNode = document.querySelector('#application_config');
    const ssr = isWishlist ? readJSON(document.querySelector('#valve-ssr-data')?.textContent) : null;
    const config = readJSON(configNode?.dataset.config) ?? ssr?.Config;
    const user = readJSON(configNode?.dataset.userinfo) ?? ssr?.UserConfig;
    const locale = /^(?:schinese|tchinese|zh\b)/i.test(config?.LANGUAGE || document.documentElement.lang || navigator.language)
        ? 'zh-CN' : 'en';
    const local = (zh, en) => locale === 'zh-CN' ? zh : en;
    const numbers = new Intl.NumberFormat(locale);
    const statusLabels = {
        owned: local('已拥有', 'Owned'),
        wishlist: local('在愿望单中', 'Wishlisted'),
        ignored: local('已忽略', 'Ignored'),
    };
    const gm = typeof GM === 'object' ? GM : {};
    const readValue = gm.getValue?.bind(gm) || (typeof GM_getValue === 'function' ? GM_getValue : null);
    const writeValue = gm.setValue?.bind(gm) || (typeof GM_setValue === 'function' ? GM_setValue : null);
    const request = gm.xmlHttpRequest?.bind(gm) || (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null);

    const style = document.createElement('style');
    style.textContent = `
        .asu-panel { background: #192630; color: #c7d5e0; border: 1px solid #314758;
            border-radius: 5px; margin: 12px 0; padding: 12px; font-size: 13px; line-height: 1.5; }
        .asu-panel h2 { margin: 0 0 8px; padding: 0; border: 0; color: #e8f3ff;
            letter-spacing: normal; text-transform: none; font-size: 15px; }
        .asu-panel p { margin: 5px 0; }
        .asu-panel a { color: #8ed6fb; text-decoration: underline; }
        .asu-panel a:hover, .asu-panel a:focus-visible { color: #fff; }
        .asu-links, .asu-actions, .asu-range { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
        .asu-panel details, .asu-slot:not(:empty) { margin-top: 10px; }
        .asu-panel summary { cursor: pointer; color: #e8f3ff; }
        .asu-panel button { background: #2c4b60; border: 0; border-radius: 3px;
            padding: 4px 10px; color: #eef7ff; cursor: pointer; font: inherit; }
        .asu-panel button:disabled { opacity: .65; cursor: default; }
        .asu-panel input[type=number], .asu-panel textarea { box-sizing: border-box; color: #e8f3ff;
            background: #101921; border: 1px solid #536d80; border-radius: 3px; padding: 4px; font: inherit; }
        .asu-panel input[type=number] { width: 6em; max-width: 100%; }
        .asu-panel textarea { display: block; width: 100%; min-height: 70px; resize: vertical; margin: 6px 0; }
        .asu-panel fieldset { border: 0; padding: 0; margin: 8px 0; min-width: 0; }
        .asu-panel fieldset label { display: grid; gap: 2px; }
        .asu-panel legend { padding: 0; }
        .asu-panel .asu-status { font-weight: bold; }
        [data-asu-status=owned] { --asu-status-color: #85d5ad; }
        [data-asu-status=wishlist] { --asu-status-color: #8bd0fa; }
        [data-asu-status=ignored] { --asu-status-color: #e6be90; }
        a[data-asu-status], .search_result_row[data-asu-status] {
            outline: 2px solid var(--asu-status-color); outline-offset: -2px; }
        .asu-panel .asu-status { color: var(--asu-status-color); }
        .search_result_row[data-asu-filtered] { display: none !important; }
        /* Keep the price strip's margins inside the height Steam measures for each virtual row. */
        [data-index]:has(.asu-wishlist-price) { display: flow-root; }
        .asu-wishlist-price { display: flex; flex-wrap: wrap; align-items: baseline;
            gap: 3px 14px; margin: 4px 0 10px; padding: 5px 10px; background: #192630;
            border-radius: 3px; font: 12px/1.5 system-ui, sans-serif; color: #c7d5e0; }
        .asu-wishlist-price strong { color: #e8f3ff; font-weight: 600; }
        .asu-wishlist-price a, .asu-wishlist-price button { color: #8ed6fb; text-decoration: underline; }
        .asu-wishlist-price button { font: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
    `;
    document.head.append(style);

    const api = 'https://api.augmentedsteam.com';
    const productPath = /^\/(app|sub|bundle)\/(\d+)(?:\/|$)/i;
    const product = path.match(productPath);
    const productType = product?.[1].toLowerCase();
    const productId = Number(product?.[2]);
    const isSearch = /^\/search(?:\/|$)/i.test(path);
    const candidateSelector = 'a[href*="/app/"], a[href*="/sub/"], a[href*="/bundle/"], a[data-ds-appid], a[data-asu-status], .search_result_row';
    const statusClasses = ['ds_owned', 'ds_wishlist', 'ds_ignored'];
    const statuses = Object.keys(statusLabels);
    let accountData;
    let statusNode;

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function link(text, url, hosts) {
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
            if (hosts && !hosts.includes(parsed.hostname)) return null;
            const anchor = element('a', text);
            anchor.href = parsed.href;
            anchor.target = '_blank';
            anchor.rel = 'noopener noreferrer';
            return anchor;
        } catch {
            return null;
        }
    }

    async function apiJSON(endpoint, body) {
        const init = body ? {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(body),
        } : { method: 'GET' };
        if (!request) {
            const result = await fetch(api + endpoint, { ...init, credentials: 'omit' });
            if (!result.ok) throw new Error(`HTTP ${result.status}`);
            return result.json();
        }

        const response = await new Promise((resolve, reject) => {
            const fail = () => reject(new Error('Augmented Steam API request failed'));
            const pending = request({
                url: api + endpoint,
                method: init.method,
                headers: init.headers,
                data: init.body,
                responseType: 'text',
                anonymous: true,
                timeout: 12000,
                onload: resolve,
                onerror: fail,
                ontimeout: fail,
                onabort: fail,
            });
            pending?.then?.(resolve, reject);
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
        return JSON.parse(response.responseText ?? response.response);
    }

    function appendLinks(target, anchors) {
        target.append(...anchors.filter(Boolean));
    }

    function appendField(target, label, value, anchor, tag = 'p') {
        const row = element(tag);
        row.append(element('strong', label), ' ', anchor || value);
        target.append(row);
    }

    function validCountry(...codes) {
        return codes.find(code => typeof code === 'string' && /^[a-z]{2}$/i.test(code))?.toUpperCase();
    }

    function countryCode() {
        return validCountry(user?.country_code, config?.COUNTRY) ?? 'US';
    }

    function wishlistCountryCode() {
        const country = validCountry(user?.country_code, config?.COUNTRY);
        if (country) return country;
        // Steam removes the SSR JSON after copying it into page-world variables.
        const bridge = element('script');
        bridge.nonce = document.querySelector('script[nonce]')?.nonce ?? '';
        bridge.textContent = 'document.currentScript.dataset.country = window.UserConfig?.country_code ?? window.Config?.COUNTRY ?? "";';
        document.head.append(bridge);
        const pageCountry = validCountry(bridge.dataset.country);
        bridge.remove();
        return pageCountry ?? countryCode();
    }

    const priceSymbols = {
        'HK$': 'HKD', 'NT$': 'TWD', 'US$': 'USD', 'CDN$': 'CAD', 'CA$': 'CAD',
        'A$': 'AUD', 'AU$': 'AUD', 'NZ$': 'NZD', 'S$': 'SGD', 'R$': 'BRL',
        '€': 'EUR', '£': 'GBP', '₩': 'KRW', '₹': 'INR', '₱': 'PHP', '₫': 'VND',
        '₽': 'RUB', '฿': 'THB', '₪': 'ILS', '₴': 'UAH', 'zł': 'PLN',
    };
    let storeCurrencyPromise;
    let storeRatesPromise;

    function isCurrencyCode(value) {
        return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
    }

    async function detectStoreCurrency(country) {
        const metadata = document.querySelector('meta[itemprop="priceCurrency"]')?.content;
        if (isCurrencyCode(metadata)) return metadata;

        const selector = isWishlist
            ? '.-HQzBzl6lqI-, #wishlist_ctn .discount_final_price, #wishlist_ctn .price'
            : '.game_area_purchase .discount_final_price, .game_area_purchase .game_purchase_price';
        for (const node of document.querySelectorAll(selector)) {
            const text = node.textContent.trim();
            const token = text.match(/^([^\d\s]+)\s*\d/)?.[1] ?? text.match(/\d\s*([^\d\s]+)$/)?.[1];
            if (Object.hasOwn(priceSymbols, token)) return priceSymbols[token];
            if (isCurrencyCode(token)) return token;
        }

        // A bare dollar or yen sign is ambiguous. Ask Steam for the storefront's ISO code.
        try {
            const url = `/api/appdetails?appids=620&filters=price_overview&cc=${country.toLowerCase()}`;
            const response = await fetch(url, {
                credentials: 'same-origin', signal: AbortSignal.timeout?.(4000),
            });
            if (!response.ok) return;
            const data = await response.json();
            const currency = data?.['620']?.data?.price_overview?.currency;
            if (isCurrencyCode(currency)) return currency;
        } catch {
            // Prices can still be shown in the currencies supplied by IsThereAnyDeal.
        }
    }

    function formatMoney(price) {
        if (!Number.isFinite(price?.amount) || !isCurrencyCode(price.currency)) return '';
        const text = new Intl.NumberFormat(locale, { style: 'currency', currency: price.currency }).format(price.amount);
        return price.converted ? `≈ ${text}` : text;
    }

    function formatDate(value) {
        const date = new Date(value);
        return value && !Number.isNaN(date.getTime()) ? date.toLocaleDateString(locale) : '';
    }

    function formatDeal(deal, includeDate = false) {
        const money = formatMoney(deal?.displayPrice ?? deal?.price);
        if (!money) return '';
        const cut = Number.isFinite(deal.cut) && deal.cut > 0 ? `−${deal.cut}%` : '';
        const date = includeDate && formatDate(deal.timestamp);
        return [money, deal.shop?.name, cut, date].filter(Boolean).join(' · ');
    }

    async function loadPrices(country, items) {
        storeCurrencyPromise ??= detectStoreCurrency(country);
        const [result, currency] = await Promise.all([
            apiJSON('/prices/v2', {
                country, apps: [], subs: [], bundles: [], voucher: true, shops: [], ...items,
            }),
            storeCurrencyPromise,
        ]);
        if (!result?.prices || typeof result.prices !== 'object') throw new Error('Invalid price data');
        if (currency) {
            const foreign = Object.values(result.prices).flatMap(deal => [deal?.current, deal?.lowest])
                .filter(offer => isCurrencyCode(offer?.price?.currency) && offer.price.currency !== currency);
            if (foreign.length) {
                storeRatesPromise ??= apiJSON(`/rates/v1?to=${currency}`).catch(() => null);
                const rates = await storeRatesPromise;
                for (const offer of foreign) {
                    const rate = rates?.[offer.price.currency]?.[currency];
                    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(offer.price.amount)) continue;
                    offer.displayPrice = { amount: offer.price.amount * rate, currency, converted: true };
                }
            }
        }
        return result.prices;
    }

    function appendDeal(target, deal, tag = 'p') {
        const current = formatDeal(deal?.current);
        const lowest = formatDeal(deal?.lowest, true);
        if (current) {
            appendField(target, local('当前最低', 'Best current price'), current,
                link(current, deal.current.url, ['itad.link', 'isthereanydeal.com']), tag);
            if (deal.current.voucher) {
                appendField(target, local('优惠码', 'Voucher'), deal.current.voucher, null, tag);
            }
        }
        if (lowest) appendField(target, local('历史最低', 'Historical low'), lowest, null, tag);
        if (!current && !lowest) target.append(element(tag, local('该地区暂无比价记录。', 'No prices recorded for this region.')));
        const history = link(local('价格历史', 'Price history'), deal?.urls?.history, ['isthereanydeal.com']);
        if (history) target.append(history);
    }

    async function renderPrices(slot, type, id) {
        const country = countryCode();
        slot.replaceChildren(element('p', local('正在查询比价…', 'Looking up prices…')));
        try {
            const prices = await loadPrices(country, { [`${type}s`]: [id] });
            slot.replaceChildren();
            appendField(slot, local('比价地区', 'Price region'), country);
            appendDeal(slot, prices[`${type}/${id}`]);
        } catch {
            const retry = element('button', local('重试', 'Retry'));
            retry.type = 'button';
            retry.addEventListener('click', () => void renderPrices(slot, type, id));
            const row = element('p', null, 'asu-actions');
            row.append(local('暂时无法获取比价。', 'Price data is temporarily unavailable.'), retry);
            slot.replaceChildren(row);
        }
    }

    async function renderAppInfo(slot, id) {
        const details = await apiJSON(`/app/${id}/v2`).catch(() => null);
        if (!details) return;
        const { players, family_sharing: family, hltb, reviews } = details;
        const playerStats = [
            [players?.recent, local('当前在线', 'Recent players')],
            [players?.peak_today, local('今日峰值', "Today's peak")],
            [players?.peak_all, local('历史峰值', 'All-time peak')],
        ].filter(([value]) => Number.isFinite(value) && value > 0);
        if (playerStats.length) {
            appendField(slot, local('玩家数', 'Players'),
                playerStats.map(([value, label]) => `${label} ${numbers.format(value)}`).join(' · '));
        }
        const durations = [
            [hltb?.story, local('主线', 'Main story')],
            [hltb?.extras, local('主线＋支线', 'Main + extras')],
            [hltb?.complete, local('全收集', 'Completionist')],
        ].filter(([value]) => Number.isFinite(value) && value > 0);
        if (durations.length) {
            const times = durations.map(([minutes, label]) =>
                `${label} ${(minutes / 60).toFixed(1)} ${local('小时', 'h')}`).join(' · ');
            appendField(slot, 'HowLongToBeat', times, link(times, hltb.url, ['howlongtobeat.com']));
        }
        if (typeof family === 'boolean') {
            appendField(slot, local('Steam 家庭共享', 'Steam Families'), family
                ? local('支持', 'Supported') : local('不支持', 'Unavailable'));
        }
        for (const [review, source, hosts] of [
            [reviews?.metauser, 'Metacritic', ['www.metacritic.com', 'metacritic.com']],
            [reviews?.opencritic, 'OpenCritic', ['opencritic.com', 'www.opencritic.com']],
        ]) {
            if (!Number.isFinite(review?.score)) continue;
            const score = `${review.score}/100`;
            appendField(slot, source, score, link(score, review.url, hosts));
        }
    }

    function addNotes(panel, id) {
        if (!readValue || !writeValue) return;
        const details = element('details');
        const title = local('游戏备注', 'Game notes');
        const summary = element('summary', title);
        const textarea = element('textarea');
        textarea.setAttribute('aria-label', title);
        textarea.maxLength = 5000;
        textarea.disabled = true;
        const save = element('button', local('保存备注', 'Save note'));
        save.type = 'button';
        save.disabled = true;
        const status = element('span', local('正在读取…', 'Loading…'));
        status.setAttribute('role', 'status');
        const actions = element('div', null, 'asu-actions');
        actions.append(save, status);
        details.append(summary, textarea, actions);
        panel.append(details);

        const key = `note:app:${id}`;
        details.addEventListener('toggle', async () => {
            try {
                const value = await readValue(key, '');
                textarea.value = typeof value === 'string' ? value : '';
                textarea.disabled = false;
                save.disabled = false;
                status.textContent = '';
            } catch {
                status.textContent = local('暂时无法读取备注。', 'The note could not be loaded.');
            }
        }, { once: true });
        save.addEventListener('click', async () => {
            save.disabled = true;
            textarea.disabled = true;
            try {
                await writeValue(key, textarea.value);
                status.textContent = local('已保存', 'Saved');
            } catch {
                status.textContent = local('保存失败，请重试。', 'Could not save. Try again.');
            } finally {
                textarea.disabled = false;
                save.disabled = false;
            }
        });
    }

    function mountProduct() {
        const placement = productType === 'app'
            ? document.querySelector('#game_area_purchase, .leftcol #game_area_description')
            : document.querySelector('#game_area_purchase_bottom, #game_area_purchase_top');
        if (!placement || document.querySelector('#asu-product')) return;

        const panel = element('section', null, 'asu-panel');
        panel.id = 'asu-product';
        panel.append(element('h2', 'Augmented Steam'));
        statusNode = element('p', null, 'asu-status');
        statusNode.hidden = true;
        panel.append(statusNode);

        const links = element('div', null, 'asu-links');
        appendLinks(links, [
            link('SteamDB', `https://steamdb.info/${productType}/${productId}/`),
            link('IsThereAnyDeal', `https://isthereanydeal.com/steam/${productType}/${productId}/`),
            productType === 'app' && link('PCGamingWiki', `https://pcgamingwiki.com/api/appid.php?appid=${productId}`),
        ]);
        panel.append(links);
        const priceSlot = element('div', null, 'asu-slot');
        priceSlot.setAttribute('aria-live', 'polite');
        panel.append(priceSlot);
        if (productType === 'app') {
            const infoSlot = element('div', null, 'asu-slot');
            panel.append(infoSlot);
            void renderAppInfo(infoSlot, productId);
            addNotes(panel, productId);
        }
        // Steam may move the purchase block into a hidden mobile drawer.
        placement.before(panel);
        void renderPrices(priceSlot, productType, productId);
    }

    function statusFor(type, id) {
        if (type === 'sub') return accountData?.ownedPackages.has(id) ? 'owned' : undefined;
        if (type !== 'app') return undefined;
        if (accountData?.owned.has(id)) return 'owned';
        if (accountData?.wishlist.has(id)) return 'wishlist';
        if (accountData?.ignored.has(id)) return 'ignored';
        return undefined;
    }

    function steamItem(node) {
        const rawLink = node.getAttribute('href');
        if (rawLink) {
            try {
                const url = new URL(rawLink, location.href);
                const match = url.origin === location.origin && url.pathname.match(productPath);
                if (match) return [match[1].toLowerCase(), Number(match[2])];
                return [];
            } catch {
                return [];
            }
        }
        const appId = node.dataset.dsAppid?.match(/^\d+$/)?.[0];
        return appId ? ['app', Number(appId)] : [];
    }

    function decorate(node, status) {
        if (status) node.dataset.asuStatus = status;
        else delete node.dataset.asuStatus;
    }

    function updateHighlights(nodes) {
        for (const node of nodes) {
            if (node.closest('.asu-panel')) continue;
            const [type, id] = steamItem(node);
            if (!id || (!node.querySelector('img, .title') && !node.classList.contains('search_result_row'))) {
                decorate(node);
                continue;
            }
            const nativeIndex = statusClasses.findIndex(name => node.classList.contains(name));
            decorate(node, statuses[nativeIndex] || statusFor(type, id));
        }
        if (statusNode) {
            const status = statusFor(productType, productId);
            decorate(statusNode, status);
            statusNode.textContent = status ? statusLabels[status] : '';
            statusNode.hidden = !status;
        }
    }

    let lastAccountCheck = 0;
    let checkingAccount = false;
    async function refreshAccount() {
        if (user?.logged_in !== true || checkingAccount || Date.now() - lastAccountCheck < 60000) return;
        checkingAccount = true;
        lastAccountCheck = Date.now();
        try {
            const response = await fetch('/dynamicstore/userdata/', { cache: 'no-store', credentials: 'same-origin' });
            if (!response.ok) return;
            const data = await response.json();
            const ids = list => new Set(Array.isArray(list) ? list.map(Number) : []);
            accountData = {
                owned: ids(data?.rgOwnedApps),
                ownedPackages: ids(data?.rgOwnedPackages),
                wishlist: ids(data?.rgWishlist),
                ignored: new Set(Object.keys(data?.rgIgnoredApps ?? {}).map(Number)),
            };
            schedule();
        } catch {
            // Steam's own status classes can still be used.
        } finally {
            checkingAccount = false;
        }
    }

    let filters;
    let earlyAccess;
    let earlyLoading = false;
    function addRange(panel, title, max) {
        const group = element('fieldset');
        group.append(element('legend', title));
        const row = element('div', null, 'asu-range');
        const inputs = [local('最低', 'Min'), local('最高', 'Max')].map(label => {
            const wrapper = element('label', label);
            const input = element('input');
            input.type = 'number';
            input.min = 0;
            if (Number.isFinite(max)) input.max = max;
            input.step = 1;
            wrapper.append(input);
            row.append(wrapper);
            input.addEventListener('input', schedule);
            input.addEventListener('keydown', event => {
                if (event.key === 'Enter') event.preventDefault();
            });
            return input;
        });
        group.append(row);
        panel.append(group);
        return inputs;
    }

    function mountFilters() {
        const sidebar = document.querySelector('#additional_search_options');
        if (!sidebar || filters?.panel.isConnected) return;
        if (filters) {
            sidebar.prepend(filters.panel);
            return;
        }

        const panel = element('section', null, 'asu-panel');
        panel.id = 'asu-search';
        panel.append(element('h2', local('进阶筛选', 'Advanced filters')));
        const rating = addRange(panel, local('好评率（%）', 'Positive reviews (%)'), 100);
        const count = addRange(panel, local('评测数', 'Review count'));
        const early = element('input');
        early.type = 'checkbox';
        const label = element('label');
        label.append(early, ' ', local('隐藏抢先体验游戏', 'Hide Early Access games'));
        panel.append(label);
        const report = element('p');
        report.setAttribute('aria-live', 'polite');
        const error = element('p');
        error.setAttribute('role', 'status');
        const reset = element('button', local('清除筛选', 'Clear filters'));
        reset.type = 'button';
        reset.addEventListener('click', () => {
            for (const field of [...rating, ...count]) field.value = '';
            early.checked = false;
            error.textContent = '';
            schedule();
        });
        early.addEventListener('change', async () => {
            if (early.checked && !earlyAccess && !earlyLoading) {
                earlyLoading = true;
                error.textContent = local('正在读取抢先体验列表…', 'Loading Early Access games…');
                try {
                    const ids = await apiJSON('/early-access/v1');
                    if (!Array.isArray(ids)) throw new Error('Invalid Early Access list');
                    earlyAccess = new Set(ids.map(Number));
                    error.textContent = '';
                } catch {
                    if (early.checked) {
                        early.checked = false;
                        error.textContent = local('列表加载失败，勾选可重试。', 'List unavailable. Check the box to retry.');
                    }
                } finally {
                    earlyLoading = false;
                }
            } else if (!early.checked) {
                error.textContent = '';
            }
            schedule();
        });
        panel.append(report, error, reset);
        filters = { panel, rating, count, early, report };
        sidebar.prepend(panel);
    }

    function reviewStats(row) {
        const tooltip = row.querySelector('.search_review_summary')?.dataset.tooltipHtml ?? '';
        const text = tooltip.replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160|#8239);/gi, ' ').normalize('NFKC');
        const percentage = text.match(/(\d{1,3}(?:[.,]\d+)?)\s*%/);
        const reviewText = percentage ? text.replace(percentage[0], ' ') : '';
        const count = reviewText.match(/\d+(?:[,. '\u2019]\d{3})*/)?.[0];
        return [percentage ? Number(percentage[1].replace(',', '.')) : null,
            count ? Number(count.replace(/[^\d]/g, '')) : null];
    }

    function filterResults(rows) {
        if (!filters) return;
        const range = inputs => inputs.map((input, index) =>
            input.value !== '' && input.validity.valid ? input.valueAsNumber : (index === 0 ? 0 : Infinity));
        const matchesRange = (value, [min, max]) => value === null
            ? min === 0 && max === Infinity
            : value >= min && value <= max;
        const rating = range(filters.rating);
        const count = range(filters.count);
        let matches = 0;
        for (const row of rows) {
            const [score, reviews] = reviewStats(row);
            const [type, id] = steamItem(row);
            const early = filters.early.checked && type === 'app' && earlyAccess?.has(id);
            const keep = !early && matchesRange(score, rating) && matchesRange(reviews, count);
            row.toggleAttribute('data-asu-filtered', !keep);
            if (keep) matches++;
        }
        const total = rows.length;
        const report = local(`已加载 ${total} 条，符合 ${matches} 条`, `${matches} matches among ${total} loaded`);
        if (filters.report.textContent !== report) filters.report.textContent = report;
    }

    const wishlistRows = '.PLkUpk974nY- [data-index], section.jGMVnjZbmZM- [data-index], #wishlist_ctn .wishlist_row';
    const wishlistDeals = new Map();
    const renderedWishlistDeals = new WeakMap();
    const priceUnavailable = Symbol('price unavailable');
    let wishlistReady = !isWishlist;
    let wishlistCountry;
    let wishlistLoading = false;

    async function loadWishlistPrices(ids) {
        wishlistLoading = true;
        try {
            wishlistCountry ??= wishlistCountryCode();
            const prices = await loadPrices(wishlistCountry, { apps: ids });
            for (const id of ids) wishlistDeals.set(id, prices[`app/${id}`] ?? null);
        } catch {
            for (const id of ids) wishlistDeals.set(id, priceUnavailable);
        } finally {
            wishlistLoading = false;
            schedule();
        }
    }

    function updateWishlistPrices() {
        const missing = new Set();
        for (const row of document.querySelectorAll(wishlistRows)) {
            const title = row.querySelector('a.I8vuMMV-osE-[href], a.title[href]') ?? row.querySelector('a[href*="/app/"]');
            const [type, id] = title ? steamItem(title) : [];
            let slot = row.querySelector('.asu-wishlist-price');
            if (type !== 'app' || !id) {
                slot?.remove();
                continue;
            }
            const deal = wishlistDeals.get(id);
            if (deal === undefined) missing.add(id);
            const rendered = renderedWishlistDeals.get(slot);
            if (rendered?.id === id && rendered.deal === deal) continue;

            if (!slot) {
                slot = element('div', null, 'asu-wishlist-price');
                const card = row.querySelector('.PE-3oq-yIvg-');
                if (card) card.after(slot);
                else row.append(slot);
            }
            renderedWishlistDeals.set(slot, { id, deal });
            slot.replaceChildren();
            if (deal === undefined) {
                slot.textContent = local('正在查询比价…', 'Looking up prices…');
            } else if (deal === priceUnavailable) {
                const retry = element('button', local('重试', 'Retry'));
                retry.type = 'button';
                retry.addEventListener('click', () => {
                    if (wishlistDeals.get(id) === priceUnavailable) wishlistDeals.delete(id);
                    schedule();
                });
                slot.append(local('暂时无法获取比价。', 'Price data is temporarily unavailable.'), retry);
            } else {
                appendDeal(slot, deal, 'span');
            }
        }
        if (!wishlistLoading && missing.size) void loadWishlistPrices([...missing].slice(0, 40));
    }

    let frame = 0;
    function schedule() {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!wishlistReady) return;
            if (product) mountProduct();
            const cards = document.querySelectorAll(candidateSelector);
            updateHighlights(cards);
            if (isSearch) {
                mountFilters();
                filterResults(document.querySelectorAll('#search_resultsRows .search_result_row'));
            }
            if (isWishlist) updateWishlistPrices();
        });
    }

    const observed = '#search_resultsRows, #additional_search_options, #game_area_purchase, #game_area_purchase_bottom, #game_area_purchase_top, .search_review_summary';
    new MutationObserver(records => {
        const relevant = records.some(record => {
            const target = record.target;
            if (target.closest?.('.asu-panel, .asu-wishlist-price')) return false;
            if (target.matches?.(candidateSelector) || target.matches?.(observed)) return true;
            if (isWishlist && record.attributeName === 'href' && target.closest?.(wishlistRows)) return true;
            if (record.type === 'attributes') return false;
            return [...record.addedNodes, ...record.removedNodes].some(node =>
                node.nodeType === Node.ELEMENT_NODE
                && (node.matches(candidateSelector + ', ' + observed) || node.querySelector(candidateSelector + ', ' + observed)));
        });
        if (relevant) schedule();
    }).observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'href', 'data-ds-appid', 'data-tooltip-html'],
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void refreshAccount();
    });
    if (isWishlist) {
        // Wait for Steam's React modules to hydrate the server-rendered rows.
        const startWishlist = () => setTimeout(() => {
            wishlistReady = true;
            schedule();
        }, 100);
        if (document.readyState === 'complete') startWishlist();
        else window.addEventListener('load', startWishlist, { once: true });
    } else {
        schedule();
    }
    void refreshAccount();
})();
