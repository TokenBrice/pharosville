/** The operator's real Chrome. Zero dependencies, so gates can ask "is it installed?" without loading Playwright. */
export const CHROME_PATH = process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "/opt/google/chrome/chrome";
