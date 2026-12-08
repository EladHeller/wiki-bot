const SEARCH_URL = 'https://www.knesset.gov.il/WebSiteApi/knessetapi/BillsLegislation/GetLgsFullSearchBills';
const PASSED_BILLS_RESULT_TYPE = 2;
const PRIVATE_BILL_TYPE = '54';

type SearchResponse = {
  sideItems?: { ResultType: number; Count: number }[];
};

export default async function getAcceptedPrivateBillCount(memberId: string): Promise<number> {
  const response = await fetch(SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      Subject: '',
      IsPrevNames: true,
      KnessetIds: '',
      KnessetPrevsKeys: '',
      CommitteeIds: '',
      CommitteeGroupsIds: '',
      CommitteeCategorieIds: '',
      FromPublicationDate: null,
      ToPublicationDate: null,
      FromStartDate: null,
      ToStartDate: null,
      FromValidityDate: null,
      ToValidityDate: null,
      SessionTypesIds: '',
      LgsTypes: PRIVATE_BILL_TYPE,
      FromNumber: null,
      ToNumber: null,
      MkIDs: memberId,
      InitiatorStatusIDs: '',
      SituationStateIDs: '',
      SituationStateResonsIDs: '',
      LegislationStepsIDs: '',
      LegislationSubStepsIDs: '',
      IsContinuity: null,
      IsSplit: null,
      IsUnion: null,
      IsCorrection: null,
      PublicationSeriesIDs: '',
      MagazineNumberFrom: null,
      MagazineNumberTo: null,
      ProcessesIds: '',
      CommitteDecisionIDs: '',
      ResultType: PASSED_BILLS_RESULT_TYPE,
      PageNumber: 1,
      RowsPerPage: 1,
      Sort: 'd',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Knesset legislation search for ${memberId} failed (HTTP ${response.status})`);
  }

  const result = await response.json() as SearchResponse | null;
  const count = result?.sideItems?.find((item) => item.ResultType === PASSED_BILLS_RESULT_TYPE)?.Count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Knesset legislation search for ${memberId} did not return a valid accepted bill count`);
  }

  return count;
}
