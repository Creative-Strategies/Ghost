import React, {useEffect, useState} from 'react';

function message({id, included, published, scheduled, dirty}, state) {
    if (!id) {
        return 'New posts start in Notes. Save a draft to change this.';
    }
    if (dirty) {
        return 'Save your changes to check this version.';
    }
    if (state === 'stale') {
        return 'A different version is saved. Reload the post to check it.';
    }
    if (state === 'failed') {
        return 'The last sync failed. Retry to update Atlas.';
    }
    if (state === 'unavailable') {
        return 'Could not confirm publication with Atlas.';
    }
    if (state === 'delayed') {
        return 'Still waiting for Atlas. Check again or retry the sync.';
    }
    if (!state) {
        return 'Checking Atlas…';
    }
    if (state === 'pending') {
        return 'Waiting for Atlas to sync…';
    }
    if (!included) {
        return 'Excluded from Atlas Notes.';
    }
    if (!published) {
        return scheduled ? 'Will sync after scheduled publication.' : 'Will sync when published.';
    }
    return state === 'live' ? 'This version is live in Atlas.' : 'Waiting for Atlas to sync…';
}

export default function NotesPanel(props) {
    const {id, revision, included, published, dirty, url, onToggle, onPreview, readStatus, retry} = props;
    const [result, setResult] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const key = [id, Number(revision), included, published, dirty, refresh].join('/');
    const current = result?.key === key ? result : null;

    useEffect(() => {
        if (!id || dirty) {
            return;
        }
        let cancelled = false;
        let timer;
        let attempts = 0;

        async function check() {
            try {
                const status = await readStatus(id);
                if (cancelled) {
                    return;
                }
                if (status.state === 'live' && status.revision !== Number(revision)) {
                    setResult({...status, key, state: 'stale'});
                    return;
                }
                const waiting = status.state === 'pending' || (included && published && status.state === 'absent');
                const retrying = refresh > 0 && status.state === 'failed' && attempts < 3;
                const poll = (waiting && attempts < 12) || retrying;
                attempts += 1;
                setResult({...status, key, state: waiting && !poll ? 'delayed' : status.state});
                if (poll) {
                    timer = setTimeout(check, 5000);
                }
            } catch {
                if (!cancelled) {
                    setResult({key, state: 'unavailable'});
                }
            }
        }

        check();
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [key, id, revision, dirty, included, published, readStatus, refresh]);

    async function run(action, failure) {
        setError('');
        setBusy(true);
        try {
            await action();
            setRefresh(value => value + 1);
        } catch {
            setError(failure);
        } finally {
            setBusy(false);
        }
    }

    const live = included && published && !dirty && current?.state === 'live';
    return (
        <section aria-label="Atlas Notes" className="gh-notes-panel">
            <label className="gh-notes-choice">
                <input checked={included} disabled={!id || busy} type="checkbox"
                    onChange={event => run(() => onToggle(event.target.checked), 'Could not save the Notes setting.')} />
                Include in Atlas Notes
            </label>
            <div aria-live="polite" className={live ? 'gh-notes-live' : ''}>
                {error || (busy ? 'Updating…' : message(props, current?.state))}
            </div>
            {current?.lastSuccessfulAt && <small>Last feed sync {new Date(current.lastSuccessfulAt).toLocaleString()}</small>}
            {id && <div className="gh-notes-actions">
                <button type="button" aria-label="Preview post" onClick={onPreview}>Preview</button>
                {live && url && <a href={url} rel="noopener noreferrer" target="_blank">View in Atlas</a>}
                {!dirty && <button aria-label="Retry sync" disabled={busy} type="button" onClick={() => run(() => retry(id), 'Could not request a sync.')}>Retry sync</button>}
                {['delayed', 'unavailable', 'failed'].includes(current?.state) && <button aria-label="Check again" type="button" onClick={() => setRefresh(value => value + 1)}>Check again</button>}
            </div>}
        </section>
    );
}
