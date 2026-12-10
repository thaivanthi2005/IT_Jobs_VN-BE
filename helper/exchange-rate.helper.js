import { SUPPORTED_CURRENCIES } from "../config/currency.js";

const DAY = 24 * 60 * 60 * 1000;
const RETRY_DELAY = 5 * 60 * 1000;
const RATE_URL = "https://open.er-api.com/v6/latest/USD";

// One shared snapshot and one in-flight request per server process, not per job.
export const createExchangeRateService = ({ fetchImpl = fetch, now = Date.now } = {}) => {
  let snapshot = null;
  let freshUntil = 0;
  let retryAfter = 0;
  let pending = null;

  const current = () => ({
    ...snapshot,
    stale: now() >= freshUntil || now() >= Date.parse(snapshot.nextUpdateAt),
  });

  return async () => {
    if (snapshot && now() < freshUntil) return current();
    if (now() < retryAfter) {
      if (snapshot) return current();
      throw new Error("Exchange rates temporarily unavailable");
    }

    if (!pending) {
      pending = (async () => {
        const response = await fetchImpl(RATE_URL, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error("Exchange rate request failed");
        const data = await response.json();
        const validRates = SUPPORTED_CURRENCIES.every(
          (code) => Number.isFinite(data.rates?.[code]) && data.rates[code] > 0
        );
        if (
          data.result !== "success" || data.base_code !== "USD" || !validRates ||
          data.rates.USD !== 1 || !Number.isFinite(data.time_last_update_unix) ||
          !Number.isFinite(data.time_next_update_unix) || data.time_last_update_unix <= 0 ||
          data.time_next_update_unix <= data.time_last_update_unix
        ) {
          throw new Error("Invalid exchange rate response");
        }

        const updatedAt = new Date(data.time_last_update_unix * 1000).toISOString();
        const nextUpdateAt = new Date(data.time_next_update_unix * 1000).toISOString();
        snapshot = {
          base: "USD",
          rates: Object.fromEntries(SUPPORTED_CURRENCIES.map((code) => [code, data.rates[code]])),
          updatedAt,
          nextUpdateAt,
        };
        freshUntil = Math.min(now() + DAY, Math.max(Date.parse(nextUpdateAt), now() + RETRY_DELAY));
        retryAfter = 0;
      })().catch((error) => {
        retryAfter = now() + RETRY_DELAY;
        throw error;
      }).finally(() => {
        pending = null;
      });
    }

    try {
      await pending;
    } catch (error) {
      // A previous real snapshot is still useful; never invent a fallback rate.
      if (!snapshot) throw error;
    }
    return current();
  };
};

export const getExchangeRates = createExchangeRateService();
