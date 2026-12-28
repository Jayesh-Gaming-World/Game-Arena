export type TestSuitesPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
};

// The Test Suites workspace is a web page (TestSuitesPage.web.tsx). The Developer button is only shown on web.
export function TestSuitesPage(_props: TestSuitesPageProps) {
  return null;
}
