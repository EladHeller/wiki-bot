import axios from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import { CookieJar } from 'tough-cookie';
import { getUserAgent, objectToQueryString } from '../utilities';
import { baseLogin, getToken as getWikiToken } from './wikiLogin';
import { IBaseWikiApi, WikiApiConfig } from '../types';
import { logger } from '../utilities/logger';
import trackWrite from '../runHistory/trackWrite';
import trackRead from '../runHistory/trackRead';
import { currentRun } from '../runHistory/identity';

const wikiBaseUrl = process.env.BASE_URL;

export const defaultConfig: Partial<WikiApiConfig> = {
  baseUrl: wikiBaseUrl && `${wikiBaseUrl}/w/api.php`,
  userName: process.env.USER_NAME,
  password: process.env.PASSWORD,
};

function validateConfig(config: Partial<WikiApiConfig> = defaultConfig): config is WikiApiConfig {
  if (!config.userName || !config.password || !config.baseUrl) {
    return false;
  }
  return true;
}

const RETRY_CODES = ['read ETIMEDOUT', 'read ECONNRESET'];
const MAXLAG_SECONDS = 5;
const MAXLAG_MAX_RETRIES = 3;
const MAXLAG_DELAY_BUDGET_MS = 60_000;
const FINALIZATION_RESERVE_MS = 5_000;
const RETRY_REQUEST_BUDGET_MS = 5_000;

function remainingRequestTimeMs() {
  return (currentRun()?.deadlineMs ?? Infinity) - Date.now() - FINALIZATION_RESERVE_MS;
}

function hasRetryTime(delayMs: number) {
  return remainingRequestTimeMs() >= delayMs + RETRY_REQUEST_BUDGET_MS;
}

function withMaxlag(path: string, method?: string, data?: Record<string, any>) {
  if (method?.toUpperCase() !== 'POST') {
    return path;
  }
  const inData = data instanceof URLSearchParams && data.has('maxlag');
  if (inData || /[?&]maxlag=/.test(path)) {
    return path;
  }
  return `${path}${path.includes('?') ? '&' : '?'}maxlag=${MAXLAG_SECONDS}`;
}

function maxlagDelayMs(retryAfter: string | undefined, retryCount: number, waitedMs: number) {
  const seconds = Number(retryAfter);
  const delay = Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : MAXLAG_SECONDS * 1000 * (2 ** retryCount);
  return waitedMs + delay <= MAXLAG_DELAY_BUDGET_MS && hasRetryTime(delay) ? delay : null;
}

function isMaxlagError(error: any, status?: number, retryAfter?: string) {
  return error?.code === 'maxlag' || (status === 503 && Boolean(retryAfter));
}

export default function BaseWikiApi(apiConfig: Partial<WikiApiConfig>): IBaseWikiApi {
  const botName = process.env.BOT_NAME;
  const jar = new CookieJar();
  const client = wrapper(axios.create({
    jar,
    timeout: apiConfig.timeoutMs,
    headers: {
      'User-Agent': getUserAgent(),
    },
  }));

  const actualConfig = { ...defaultConfig, ...apiConfig };
  let token: string;
  let authenticatedUsername: Promise<string> | undefined;
  if (!validateConfig(actualConfig) || !botName || !wikiBaseUrl) {
    throw new Error('Missing username or password');
  }
  const config = actualConfig; // Just for typescript

  async function login() {
    if (token) {
      return token;
    }
    token = await baseLogin(
      config.userName,
      config.password,
      client,
      config.baseUrl,
      config.assertBot,
    );
    return token;
  }

  async function getToken(tokenType = 'login') {
    return getWikiToken(client, config.baseUrl, tokenType);
  }

  async function fetchUsername(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(5_000);
    const { data } = await client({
      url: `${config.baseUrl}?action=query&meta=userinfo&assert=user&format=json`,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const name: unknown = data.query?.userinfo?.name;
    if (typeof name !== 'string' || !name) throw new Error('MediaWiki did not return the authenticated username');
    return name;
  }

  function getUsername(signal?: AbortSignal) {
    signal?.throwIfAborted();
    authenticatedUsername ??= fetchUsername(signal).catch((error) => {
      authenticatedUsername = undefined;
      throw error;
    });
    return authenticatedUsername;
  }

  async function request(
    path: string,
    method?: string,
    data?: Record<string, any>,
    retryCount = 0,
    maxlagRetryCount = 0,
    maxlagWaitedMs = 0,
  ): Promise<any> {
    const { hostname, searchParams } = new URL(config.baseUrl + path);
    const action = (data instanceof URLSearchParams ? data.get('action') : data?.action)
      ?? searchParams.get('action') ?? 'unknown';
    const operation = `${hostname} ${action}`;
    let tracked: ReturnType<typeof trackWrite>;
    const writer = currentRun()?.writer;
    try {
      if (!token) {
        await login();
      }
      const read = trackRead(config.baseUrl, path, method);
      const queryDetails: Record<string, any> = {
        url: config.baseUrl + (read?.path ?? withMaxlag(path, method, data)),
        method: method ?? 'GET',
      };
      tracked = trackWrite(config.baseUrl, path, method, data, getUsername);
      if (data) queryDetails.data = tracked?.params ?? data;
      if (retryCount || maxlagRetryCount) {
        const remainingMs = remainingRequestTimeMs();
        if (remainingMs < RETRY_REQUEST_BUDGET_MS) {
          throw new Error(`Insufficient invocation time for retry: ${operation}`);
        }
        if (Number.isFinite(remainingMs)) {
          queryDetails.signal = AbortSignal.timeout(Math.floor(remainingMs));
        }
      }

      writer?.requested();
      const result = await client(queryDetails);

      if (result.data.error) {
        const delay = isMaxlagError(result.data.error) && maxlagRetryCount < MAXLAG_MAX_RETRIES
          ? maxlagDelayMs(result.headers?.['retry-after'], maxlagRetryCount, maxlagWaitedMs)
          : null;
        if (delay != null) {
          console.log(`maxlag, retrying ${maxlagRetryCount + 1} time: ${operation}, waiting ${delay} ms, API ${result.data.error.code}`);
          await new Promise((resolve) => { setTimeout(resolve, delay); });
          return request(path, method, data, retryCount, maxlagRetryCount + 1, maxlagWaitedMs + delay);
        }
        if (isMaxlagError(result.data.error)) {
          logger.logError(`maxlag delay budget exceeded: ${operation}, remaining request time ${remainingRequestTimeMs()} ms, ${JSON.stringify(result.data.error)}`);
        }
        logger.logError(JSON.stringify(result.data.error, null, 2));
        throw new Error(`Failed to ${method?.toUpperCase() === 'GET' ? 'get data' : 'perform action'}`);
      }
      tracked?.recordResult(result.data);
      read?.record(result.data);
      if (result.data.warnings) {
        logger.logWarning(result.data.warnings);
      }
      return result.data;
    } catch (e) {
      const retryAfter = e.response?.headers?.['retry-after'];
      const delay = isMaxlagError(e.response?.data?.error, e.response?.status, retryAfter)
        && maxlagRetryCount < MAXLAG_MAX_RETRIES
        ? maxlagDelayMs(retryAfter, maxlagRetryCount, maxlagWaitedMs)
        : null;
      if (delay != null) {
        console.log(`maxlag, retrying ${maxlagRetryCount + 1} time: ${operation}, waiting ${delay} ms, HTTP ${e.response?.status}, API ${e.response?.data?.error?.code}`);
        await new Promise((resolve) => { setTimeout(resolve, delay); });
        return request(path, method, data, retryCount, maxlagRetryCount + 1, maxlagWaitedMs + delay);
      }
      if (isMaxlagError(e.response?.data?.error, e.response?.status, retryAfter)) {
        logger.logError(`maxlag delay budget exceeded: ${operation}, remaining request time ${remainingRequestTimeMs()} ms, HTTP ${e.response?.status}, ${JSON.stringify(e.response?.data?.error)}`);
      }
      if (RETRY_CODES.includes(e.message) && retryCount < 3 && hasRetryTime(500)) {
        console.log(`retrying ${retryCount + 1} time: ${operation}, waiting 500 ms, ${e.message}`);
        await new Promise((resolve) => { setTimeout(resolve, 500); });
        return request(path, method, data, retryCount + 1, maxlagRetryCount, maxlagWaitedMs);
      }
      if (tracked) writer?.writeFailed();
      const error = e.message || e.data || e.toString();
      logger.logError(JSON.stringify(error, null, 2));
      throw new Error('Failed to perform action');
    }
  }

  async function* continueQuery(
    path: string,
    resultConverterCallback?: (result: any) => any,
    baseContinue?: Record<string, any>,
  ) {
    let result = await request(path + (baseContinue ? `&${objectToQueryString(baseContinue)}` : ''));
    while (result.continue) {
      yield resultConverterCallback ? resultConverterCallback(result) : result;
      global.continueObject = result.continue;
      result = await request(`${path}&${objectToQueryString(result.continue)}`);
    }
    yield resultConverterCallback ? resultConverterCallback(result) : result;
  }

  return {
    assertBot: config.assertBot !== false,
    login,
    request,
    continueQuery,
    getToken,
  };
}
