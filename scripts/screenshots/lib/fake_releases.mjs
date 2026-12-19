// A stand-in for GitHub's releases API on this computer, for the captures that
// show the update notice. It answers the two requests the app's update check
// makes (internal/update/checker.go): the newest release, and the notes of the
// release that is running. Point a server at it with UPDATE_CHECK_URL, which
// accepts an address on this computer only.
//
// The newest release is always one patch above the version that asks, read from
// the request's User-Agent (bracket-creator/<version>). So the notice still
// shows after DOCS_CAPTURE_VERSION is raised, with nothing to update here.
import http from 'node:http';

// `bracket-creator/v2.8.0`, with or without the v; a git-describe tail
// (`-3-gabc1234`) does not change the patch.
const USER_AGENT = /^bracket-creator\/v?(\d+)\.(\d+)\.(\d+)(?:-|$)/;

// startFakeReleases({ withdrawn }?) -> { url, stop() }
// `withdrawn`, when given, is why the running release was withdrawn: its notes
// then open with the mark the app looks for (internal/update/notes.go).
export async function startFakeReleases({ withdrawn = '' } = {}) {
  const server = http.createServer((req, res) => {
    const answer = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const asking = USER_AGENT.exec(req.headers['user-agent'] || '');
    if (!asking) return answer(400, { message: 'the User-Agent names no release' });
    const [major, minor, patch] = asking.slice(1).map(Number);
    const running = `v${major}.${minor}.${patch}`;
    const release = (tag, body) => ({ tag_name: tag, draft: false, prerelease: false, body });
    if (req.url === '/releases/latest') {
      return answer(200, release(`v${major}.${minor}.${patch + 1}`, 'Fixes.'));
    }
    if (req.url === `/releases/tags/${running}`) {
      return answer(200, release(running, withdrawn ? `> **Withdrawn:** ${withdrawn}\n\nFixes.` : 'Fixes.'));
    }
    return answer(404, { message: 'Not Found' });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => {
      server.close(resolve);
      // The app keeps its connection open between requests.
      server.closeAllConnections();
    }),
  };
}
