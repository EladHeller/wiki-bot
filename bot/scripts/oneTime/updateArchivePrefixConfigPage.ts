import { runArchivePrefixConfigPageUpdate } from '../../maintenance/closedDiscussionsArchiveBot/archivePrefixConfigPageUpdate';
import { objectToQueryString } from '../../utilities';
import WikiApi from '../../wiki/WikiApi';

function anonymousWiki() {
  const endpoint = 'https://he.wikipedia.org/w/api.php';
  async function request(path: string, method?: string) {
    if (method && method !== 'GET') throw new Error('Archive prefix config page preview only supports GET requests');
    const response = await fetch(endpoint + path, {
      headers: { 'User-Agent': 'WikiBotArchivePrefixConfigPreview/1.0 (https://github.com/EladHeller/wiki-bot)' },
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(`MediaWiki HTTP ${response.status}`);
    const data = await response.json();
    if (data.error) throw new Error(JSON.stringify(data.error));
    return data;
  }

  async function* continueQuery(
    path: string,
    select?: (data: any) => any,
    start?: Record<string, string>,
  ) {
    let continuation = start;
    do {
      const data = await request(path + (continuation ? `&${objectToQueryString(continuation)}` : ''));
      yield select ? select(data) : data;
      continuation = data.continue;
    } while (continuation);
  }

  return WikiApi({
    request,
    continueQuery,
    assertBot: false,
    login: async () => '',
    getToken: async () => { throw new Error('Preview is read-only'); },
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) {
    throw new Error('Usage: node --import tsx bot/scripts/oneTime/updateArchivePrefixConfigPage.ts [--apply]');
  }
  const apply = args[0] === '--apply';
  if (apply && process.env.BASE_URL?.replace(/\/$/, '') !== 'https://he.wikipedia.org') {
    throw new Error('BASE_URL must be https://he.wikipedia.org when applying this update');
  }
  await runArchivePrefixConfigPageUpdate(apply ? WikiApi() : anonymousWiki(), apply);
}
