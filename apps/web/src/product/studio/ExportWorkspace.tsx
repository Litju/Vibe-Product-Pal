import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PRESENTATION_ARENAS } from '../components/JourneyRail';
import type { ExportMaterializationProfile, ExportArenaSession } from './arena-sessions';

export const ExportWorkspace = ({ session }: { readonly session: ExportArenaSession }) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [destination, setDestination] = useState('VibeProductPal-V1-Export');
  const [overwrite, setOverwrite] = useState(false);
  const [profile, setProfile] = useState<ExportMaterializationProfile>('complete-project');
  useEffect(() => headingRef.current?.focus(), []);
  const canonicalProfile = state.package?.artifact.materializationProfile;
  useEffect(() => {
    if (canonicalProfile !== undefined) setProfile(canonicalProfile);
  }, [canonicalProfile]);

  const arenas = state.project.arenas;
  const upstream = PRESENTATION_ARENAS.filter((arena) => arena !== 'Export');
  const acceptedArenas = upstream.filter(
    (arena) => arenas[arena].currentAcceptedSnapshotId !== undefined,
  );
  const accepted = acceptedArenas.length === upstream.length;
  const unresolvedImpacts = PRESENTATION_ARENAS.filter(
    (arena) => arenas[arena].downstreamStatus !== 'current',
  );
  const packageMatchesProfile = state.package?.artifact.materializationProfile === profile;
  const buildReady = state.package !== null && packageMatchesProfile;
  const releaseReady = accepted && buildReady && unresolvedImpacts.length === 0;
  const acceptedExportSnapshot = arenas.Export.acceptedSnapshots.find(
    (snapshot) => snapshot.id === arenas.Export.currentAcceptedSnapshotId,
  );
  const exportAccepted =
    packageMatchesProfile &&
    acceptedExportSnapshot?.sourceWorkingRevision === arenas.Export.workingRevision;
  const readinessText = !accepted
    ? `${acceptedArenas.length} of ${upstream.length} product steps are saved.`
    : unresolvedImpacts.length > 0
      ? 'A product step changed after it was saved. Review it before exporting.'
      : !buildReady
        ? 'Check the selected files to prepare this export.'
        : !exportAccepted
          ? 'The files are checked. Confirm them to unlock export.'
          : 'Everything is ready to export.';
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;
  return (
    <div className="export-workspace">
      <header className="brainstorm-workspace-header">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            Export your app.
          </h1>
          <p>Choose the files, confirm readiness, and export to a folder.</p>
        </div>
      </header>

      {errorText && (
        <div className="brainstorm-alert" role="alert">
          <strong>Not ready yet</strong>
          <span>{errorText}</span>
        </div>
      )}
      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>

      <div className="export-body">
        <form
          className="export-main export-decision-sheet"
          onSubmit={(event) => {
            event.preventDefault();
            void session.materialize(destination.trim(), overwrite);
          }}
        >
          <section className="export-format-picker" aria-labelledby="export-format-title">
            <div>
              <p className="eyebrow">What</p>
              <h2 id="export-format-title">Choose the export</h2>
            </div>
            <div className="export-format-options">
              <button
                type="button"
                className={profile === 'complete-project' ? 'is-selected' : ''}
                aria-pressed={profile === 'complete-project'}
                onClick={() => setProfile('complete-project')}
              >
                <strong>Complete app</strong>
                <span>App files, tests, and documentation.</span>
              </button>
              <button
                type="button"
                className={profile === 'clean-source' ? 'is-selected' : ''}
                aria-pressed={profile === 'clean-source'}
                onClick={() => setProfile('clean-source')}
              >
                <strong>App files only</strong>
                <span>Just the files needed to run the app.</span>
              </button>
            </div>
          </section>

          <section className="export-readiness" aria-labelledby="export-readiness-title">
            <div>
              <p className="eyebrow">Readiness</p>
              <h2 id="export-readiness-title">
                {exportAccepted ? 'Ready to export' : 'Finish the check'}
              </h2>
              <p id="export-readiness-description">{readinessText}</p>
            </div>
            <div className="export-readiness-actions">
              <button
                className="button button-quiet"
                type="button"
                onClick={() => session.prepare(undefined, profile)}
              >
                {buildReady ? 'Check again' : 'Check files'}
              </button>
              <button
                className="button button-quiet"
                type="button"
                disabled={!buildReady || exportAccepted}
                onClick={() => session.acceptSnapshot()}
              >
                Confirm files
              </button>
            </div>
          </section>

          <section className="export-destination" aria-labelledby="export-destination-title">
            <div>
              <p className="eyebrow">Destination</p>
              <h2 id="export-destination-title">Choose the folder</h2>
            </div>
            <label htmlFor="export-destination">Folder</label>
            <input
              id="export-destination"
              value={destination}
              onChange={(event) => setDestination(event.currentTarget.value)}
            />
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(event) => setOverwrite(event.currentTarget.checked)}
              />{' '}
              Replace existing files
            </label>
          </section>

          <div className="export-primary-action">
            <div>
              <strong>
                {exportAccepted ? 'Your app is ready.' : 'Complete the readiness check.'}
              </strong>
              <span>The export action unlocks only after the files are confirmed.</span>
            </div>
            <button
              className="button button-accent"
              type="submit"
              aria-describedby="export-readiness-description"
              disabled={!releaseReady || !exportAccepted || destination.trim() === ''}
            >
              Export files
            </button>
          </div>

          {state.package === null ? null : (
            <details className="export-technical-details">
              <summary>Technical details · {state.package.files.length} files</summary>
              <ul tabIndex={0}>
                {state.package.files.map((file) => (
                  <li key={file.path}>
                    <code>{file.path}</code>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </form>
      </div>
    </div>
  );
};
