import { Icon } from '../icons';
import { wakeLockSupported } from '../wakelock';

export function KeepOpenBanner({ what }: { what: 'scan' | 'run' }) {
  return (
    <div class="callout callout--accent" role="status">
      <Icon name="info" />
      <div>
        <strong>Keep this tab open</strong>
        <p>
          The {what} runs in this tab and pauses when it closes.{' '}
          {wakeLockSupported() ? 'The screen stays on while it works.' : 'Turn off auto-lock so the screen stays on.'}
        </p>
      </div>
    </div>
  );
}
