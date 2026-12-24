import { APP_NAME, APP_VERSION, AUTHOR, LINKS, installKind } from '../../about';
import { Card } from '../components';
import { AppMark, Icon, type IconName } from '../icons';
import { accounts, route, runs, toast } from '../state';

function LinkRow({ href, icon, title, sub }: { href: string; icon: IconName; title: string; sub: string }) {
  return (
    <a class="about__link" href={href} target="_blank" rel="noopener noreferrer">
      <span class="about__ico">
        <Icon name={icon} size={18} />
      </span>
      <span class="about__txt">
        <strong>{title}</strong>
        <span>{sub}</span>
      </span>
      <Icon name="external" size={16} class="about__go" />
    </a>
  );
}

export function AboutScreen() {
  const inst = installKind();
  const debug = [
    `${APP_NAME} ${APP_VERSION}`,
    `Installed as: ${inst.label}`,
    `Browser: ${navigator.userAgent}`,
    `Accounts saved: ${accounts.value.length}`,
    `Runs: ${runs.value.length}`,
  ].join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(debug);
      toast('success', 'Copied', 'Paste it into your issue on GitHub.');
    } catch {
      toast('warn', 'Could not copy', 'Your browser blocked the clipboard.');
    }
  };
  return (
    <div class="screen">
      <div class="screen__inner">
        <header class="page-head">
          <h1 class="page-title">About</h1>
          <p class="page-sub">Version, links and where to get help.</p>
        </header>

        <Card>
          <div class="about__hero">
            <AppMark size={56} />
            <div>
              <h2 class="about__name">{APP_NAME}</h2>
              <p class="about__ver">
                Version <strong class="tabnum">{APP_VERSION}</strong> · {inst.label}
              </p>
              <p class="about__desc">Find and clean ghost followers from your own browser. No server, no login sharing.</p>
            </div>
          </div>
          <dl class="about__facts">
            <div>
              <dt>Author</dt>
              <dd>
                <a href={AUTHOR.url} target="_blank" rel="noopener noreferrer">
                  {AUTHOR.name}
                </a>
              </dd>
            </div>
            <div>
              <dt>License</dt>
              <dd>
                <a href={LINKS.license} target="_blank" rel="noopener noreferrer">
                  MIT
                </a>
                , free to use, change and share
              </dd>
            </div>
            <div>
              <dt>Your data</dt>
              <dd>
                {accounts.value.length.toLocaleString()} accounts saved in this browser only.{' '}
                <button type="button" class="link-btn" onClick={() => (route.value = 'settings')}>
                  Backup
                </button>
              </dd>
            </div>
          </dl>
        </Card>

        <Card title="Links">
          <div class="about__links">
            <LinkRow href={LINKS.thisRelease} icon="file" title="What's new" sub={`Release notes for ${APP_VERSION}`} />
            {inst.kind === 'extension' ? (
              <LinkRow href={LINKS.releases} icon="download" title="Get the latest version" sub="Download the newest extension zip" />
            ) : (
              <LinkRow href={LINKS.userscript} icon="download" title="Update now" sub="Install the newest version" />
            )}
            <LinkRow href={LINKS.site} icon="info" title="Website" sub="amirhp-com.github.io/insta-clean-nobs" />
            <LinkRow href={LINKS.guide} icon="review" title="Setup guide" sub="iPhone, Android and desktop" />
            <LinkRow href={LINKS.viewer} icon="eye" title="Report viewer" sub="Open an exported report or backup" />
            <LinkRow href={LINKS.repo} icon="user" title="Source code" sub="github.com/amirhp-com/insta-clean-nobs" />
            <LinkRow href={LINKS.issues} icon="alert" title="Report a problem" sub="Open an issue on GitHub" />
          </div>
        </Card>

        <Card title="Help with a bug report">
          <p class="muted">Copy these details and paste them into your issue. They hold no usernames or Instagram data.</p>
          <pre class="about__debug">{debug}</pre>
          <div>
            <button type="button" class="btn btn--sm" onClick={() => void copy()}>
              Copy details
            </button>
          </div>
        </Card>

        <p class="about__note muted">Not made by or affiliated with Instagram or Meta. Use at your own risk.</p>
      </div>
    </div>
  );
}
