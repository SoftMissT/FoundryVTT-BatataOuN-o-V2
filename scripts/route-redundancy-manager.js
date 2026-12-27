import {
    MODULE_ID,
    SETTINGS,
    DEFAULTS,
    JOURNAL_TYPES,
    ROUTE_TYPES,
    REDUNDANCY_PRIMARY_TYPES,
} from './constants.js';
import { getActiveRoute } from './route-profiles.js';
export const REDUNDANCY_MODES = {
    RADMIN_ONLY: 'RADMIN_ONLY',
    PRIMARY_ONLY: 'PRIMARY_ONLY',
    PRIMARY_PLUS_RADMIN: 'PRIMARY_PLUS_RADMIN',
    UNSUPPORTED: 'UNSUPPORTED',
};
export const REDUNDANCY_STATES = {
    IDLE: 'IDLE',
    PRIMARY_CONNECTED: 'PRIMARY_CONNECTED',
    RADMIN_CONNECTED: 'RADMIN_CONNECTED',
    PRIMARY_RETRYING: 'PRIMARY_RETRYING',
    RADMIN_FAILOVER: 'RADMIN_FAILOVER',
};
export const CURRENT_ROUTES = {
    PRIMARY: 'primary',
    RADMIN: 'radmin',
    NONE: 'none',
};
const MIN_FAILOVER_TIMEOUT_SECONDS = 10;
const MAX_FAILOVER_TIMEOUT_SECONDS = 120;
export function safeParseRedundancy(raw) {
    const direct = normalizeRedundancy(raw);
    if (direct) return direct;
    const text = String(raw ?? '').trim();
    if (!text)
        return {
            enabled: false,
            radminUrl: '',
        };
    try {
        return (
            normalizeRedundancy(JSON.parse(text)) ?? {
                enabled: false,
                radminUrl: '',
            }
        );
    } catch {
        return {
            enabled: false,
            radminUrl: '',
        };
    }
}

function normalizeRedundancy(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return {
        enabled: value.enabled === true,
        radminUrl: typeof value.radminUrl === 'string' ? value.radminUrl : '',
    };
}

function safeUrl(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    try {
        return new URL(text);
    } catch {
        return null;
    }
}

function originOf(value) {
    const parsed = safeUrl(value);
    if (!parsed) return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin;
}
export function isValidRadminUrl(value) {
    const parsed = safeUrl(value);
    if (!parsed) return false;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.pathname !== '/') return false;
    if (parsed.search) return false;
    if (parsed.hash) return false;
    return isValidRadminHostname(parsed.hostname);
}

function isValidRadminHostname(hostname) {
    const parts = hostname.split('.');
    if (parts.length !== 4 || parts[0] !== '26') return false;
    return parts.every((part) => {
        if (!/^\d{1,3}$/.test(part)) return false;
        const octet = Number(part);
        return Number.isInteger(octet) && octet >= 0 && octet <= 255 && String(octet) === part;
    });
}

function radminOrigin(value) {
    return isValidRadminUrl(value) ? originOf(value) : null;
}
export function buildFailoverRedirectUrl(currentHref, radminUrl) {
    try {
        const current = safeUrl(currentHref);
        if (!current) return null;
        if (current.protocol !== 'http:' && current.protocol !== 'https:') return null;
        if (!current.hostname) return null;
        const radmin = safeUrl(radminUrl);
        if (!radmin) return null;
        if (!isValidRadminUrl(radminUrl)) return null;
        const target = new URL(radmin.origin);
        target.pathname = current.pathname;
        return target.toString();
    } catch {
        return null;
    }
}
export function resolveRedundancyMode(activeRoute, redundancy = {}) {
    const route = activeRoute && typeof activeRoute === 'object' ? activeRoute : null;
    if (!route?.type) return REDUNDANCY_MODES.UNSUPPORTED;
    if (route.type === ROUTE_TYPES.RADMIN) return REDUNDANCY_MODES.RADMIN_ONLY;
    if (!REDUNDANCY_PRIMARY_TYPES.includes(route.type)) return REDUNDANCY_MODES.UNSUPPORTED;
    const redundancySafe = safeParseRedundancy(redundancy);
    if (redundancySafe.enabled !== true) return REDUNDANCY_MODES.PRIMARY_ONLY;
    const primaryOrigin = originOf(route.url);
    const radmin = radminOrigin(redundancySafe.radminUrl);
    if (!primaryOrigin || !radmin || primaryOrigin === radmin) {
        return REDUNDANCY_MODES.UNSUPPORTED;
    }
    return REDUNDANCY_MODES.PRIMARY_PLUS_RADMIN;
}
export function resolveCurrentRoute(mode, currentOrigin, primaryUrl = '', radminUrl = '') {
    const current = originOf(currentOrigin);
    switch (mode) {
        case REDUNDANCY_MODES.RADMIN_ONLY:
            return current && current === originOf(primaryUrl)
                ? CURRENT_ROUTES.RADMIN
                : CURRENT_ROUTES.NONE;
        case REDUNDANCY_MODES.PRIMARY_ONLY:
            return current && current === originOf(primaryUrl)
                ? CURRENT_ROUTES.PRIMARY
                : CURRENT_ROUTES.NONE;
        case REDUNDANCY_MODES.PRIMARY_PLUS_RADMIN: {
            const primary = originOf(primaryUrl);
            const radmin = radminOrigin(radminUrl);
            if (current && radmin && current === radmin) return CURRENT_ROUTES.RADMIN;
            if (current && primary && current === primary) return CURRENT_ROUTES.PRIMARY;
            return CURRENT_ROUTES.NONE;
        }
        default:
            return CURRENT_ROUTES.NONE;
    }
}
export function initialStateFor(_mode, currentRoute) {
    switch (currentRoute) {
        case CURRENT_ROUTES.PRIMARY:
            return REDUNDANCY_STATES.PRIMARY_CONNECTED;
        case CURRENT_ROUTES.RADMIN:
            return REDUNDANCY_STATES.RADMIN_CONNECTED;
        default:
            return REDUNDANCY_STATES.IDLE;
    }
}
export class RouteRedundancyManager {
    #mode = REDUNDANCY_MODES.UNSUPPORTED;
    #state = REDUNDANCY_STATES.IDLE;
    #currentRoute = CURRENT_ROUTES.NONE;
    #activeRoute = null;
    #redundancy = {
        enabled: false,
        radminUrl: '',
    };
    #journal = null;
    #started = false;
    #failoverTimer = null;
    #disconnectHandler = null;
    #connectHandler = null;
    #onlineHandler = null;
    #offlineHandler = null;
    #redirectIssued = false;
    constructor(journal = null) {
        this.#journal = journal;
    }
    initialize() {
        this.#readConfig();
        this.#resolveInitialState();
        this.#logStartup();
        return this;
    }
    start() {
        if (this.#started) return this;
        if (!this.#isFailoverEligible()) return this;
        this.#started = true;
        this.#bindSocketListeners();
        this.#bindNetworkListeners();
        return this;
    }
    stop() {
        this.#cancelFailoverTimer();
        const socket = game.socket;
        if (socket) {
            if (this.#disconnectHandler) socket.off('disconnect', this.#disconnectHandler);
            if (this.#connectHandler) socket.off('connect', this.#connectHandler);
        }
        if (this.#onlineHandler) window.removeEventListener('online', this.#onlineHandler);
        if (this.#offlineHandler) window.removeEventListener('offline', this.#offlineHandler);
        this.#disconnectHandler = null;
        this.#connectHandler = null;
        this.#onlineHandler = null;
        this.#offlineHandler = null;
        this.#started = false;
        return this;
    }
    get mode() {
        return this.#mode;
    }
    get state() {
        return this.#state;
    }
    get currentRoute() {
        return this.#currentRoute;
    }
    isRedundancyActive() {
        return this.#mode === REDUNDANCY_MODES.PRIMARY_PLUS_RADMIN;
    }
    #readConfig() {
        this.#activeRoute = getActiveRoute();
        this.#redundancy = safeParseRedundancy(
            game.settings.get(MODULE_ID, SETTINGS.REDUNDANCY_CONFIG)
        );
    }
    #resolveInitialState() {
        this.#mode = resolveRedundancyMode(this.#activeRoute, this.#redundancy);
        const origin = globalThis.location?.origin ?? '';
        this.#currentRoute = resolveCurrentRoute(
            this.#mode,
            origin,
            this.#activeRoute?.url ?? '',
            this.#redundancy.radminUrl
        );
        this.#state = initialStateFor(this.#mode, this.#currentRoute);
    }
    #logStartup() {
        this.#journal?.log(JOURNAL_TYPES.LIFECYCLE, {
            message: 'RouteRedundancyManager inicializado',
            mode: this.#mode,
            state: this.#state,
            currentRoute: this.#currentRoute,
            redundancyActive: this.isRedundancyActive(),
        });
    }
    #bindSocketListeners() {
        const socket = game.socket;
        if (!socket) return;
        this.#disconnectHandler = () => this.#onDisconnect();
        this.#connectHandler = () => this.#onConnect();
        socket.on('disconnect', this.#disconnectHandler);
        socket.on('connect', this.#connectHandler);
    }
    #bindNetworkListeners() {
        this.#onlineHandler = () => this.#onOnline();
        this.#offlineHandler = () => this.#onOffline();
        window.addEventListener('online', this.#onlineHandler);
        window.addEventListener('offline', this.#offlineHandler);
    }
    #onDisconnect() {
        if (!this.#isFailoverEligible()) return;
        if (navigator.onLine === false) {
            this.#cancelFailoverTimer();
            this.#setState(REDUNDANCY_STATES.PRIMARY_RETRYING);
            return;
        }
        this.#setState(REDUNDANCY_STATES.PRIMARY_RETRYING);
        this.#armFailoverTimer();
    }
    #onConnect() {
        this.#cancelFailoverTimer();
        if (
            this.#mode === REDUNDANCY_MODES.PRIMARY_PLUS_RADMIN &&
            this.#currentRoute === CURRENT_ROUTES.PRIMARY
        ) {
            this.#setState(REDUNDANCY_STATES.PRIMARY_CONNECTED);
        }
    }
    #onOffline() {
        this.#cancelFailoverTimer();
    }
    #onOnline() {
        const socket = game.socket;
        if (!socket || socket.connected !== false) return;
        if (!this.#isFailoverEligible()) return;
        this.#setState(REDUNDANCY_STATES.PRIMARY_RETRYING);
        this.#armFailoverTimer();
    }
    #onTimerExpired() {
        this.#failoverTimer = null;
        if (!this.#isFailoverEligible()) return;
        if (navigator.onLine === false) return;
        const socket = game.socket;
        if (!socket || socket.connected !== false) {
            this.#setState(REDUNDANCY_STATES.PRIMARY_CONNECTED);
            return;
        }
        this.#setState(REDUNDANCY_STATES.RADMIN_FAILOVER);
        this.#journal?.log(JOURNAL_TYPES.CONNECTION, {
            event: 'radmin-failover',
            mode: this.#mode,
            currentRoute: this.#currentRoute,
        });
        this.#executeFailoverRedirect();
    }
    #executeFailoverRedirect() {
        if (this.#redirectIssued) return;
        if (!this.#isFailoverEligible()) return;
        if (this.#state !== REDUNDANCY_STATES.RADMIN_FAILOVER) return;
        if (navigator.onLine === false) return;
        const socket = game.socket;
        if (!socket || socket.connected !== false) return;
        const primaryOrigin = originOf(this.#activeRoute?.url);
        const currentOrigin = globalThis.location?.origin ?? '';
        if (!primaryOrigin || currentOrigin !== primaryOrigin) return;
        const targetUrl = buildFailoverRedirectUrl(
            globalThis.location?.href ?? '',
            this.#redundancy.radminUrl
        );
        if (!targetUrl) {
            this.#journal?.log(JOURNAL_TYPES.ERROR, {
                event: 'failover-redirect-blocked',
                reason: 'url-build-failed',
            });
            return;
        }
        this.#redirectIssued = true;
        try {
            globalThis.location.replace(targetUrl);
            this.#journal?.log(JOURNAL_TYPES.CONNECTION, {
                event: 'failover-redirect',
                targetUrl,
            });
        } catch (err) {
            this.#journal?.log(JOURNAL_TYPES.ERROR, {
                event: 'failover-redirect-error',
                error: String(err?.message ?? err),
            });
        }
    }
    #isFailoverEligible() {
        return (
            this.#mode === REDUNDANCY_MODES.PRIMARY_PLUS_RADMIN &&
            this.#currentRoute === CURRENT_ROUTES.PRIMARY
        );
    }
    #armFailoverTimer() {
        if (!this.#isFailoverEligible()) return;
        if (navigator.onLine === false) return;
        if (this.#failoverTimer !== null) return;
        const timeoutSeconds = this.#readFailoverTimeoutSeconds();
        this.#failoverTimer = setTimeout(() => this.#onTimerExpired(), timeoutSeconds * 1e3);
    }
    #cancelFailoverTimer() {
        if (this.#failoverTimer !== null) {
            clearTimeout(this.#failoverTimer);
            this.#failoverTimer = null;
        }
    }
    #readFailoverTimeoutSeconds() {
        const raw = game.settings.get(MODULE_ID, SETTINGS.FAILOVER_TIMEOUT);
        if (raw === null || raw === undefined || raw === '') {
            return DEFAULTS.FAILOVER_TIMEOUT_SECONDS;
        }
        const value = Number(raw);
        if (!Number.isFinite(value)) return DEFAULTS.FAILOVER_TIMEOUT_SECONDS;
        return Math.min(
            Math.max(value, MIN_FAILOVER_TIMEOUT_SECONDS),
            MAX_FAILOVER_TIMEOUT_SECONDS
        );
    }
    #setState(next) {
        if (this.#state === next) return;
        this.#state = next;
    }
}
