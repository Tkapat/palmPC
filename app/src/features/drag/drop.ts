import type { PalmApi } from '../../api/client';
import { native } from '../../native';
import { useBrowsers, locationLabel } from '../../state/browsers';
import { useJobs } from '../../state/jobs';
import {
  findDropZone,
  useDrag,
  type DropDestination,
  type DropSource,
} from '../../state/drag';
import { useIncoming } from '../../state/incoming';
import { downloadSpec, incomingSpec, uploadSpec } from '../browser/crossTransfer';

/** The folder the user is looking at right now, falling back to the other browser. */
export function activeDestination(): DropDestination | null {
  const { active, laptop, phone } = useBrowsers.getState();
  const laptopDestination: DropDestination | null = laptop.root
    ? {
        kind: 'laptop',
        root: laptop.root,
        path: laptop.path,
        label: locationLabel(laptop),
        writable: laptop.writable,
      }
    : null;
  const phoneDestination: DropDestination = {
    kind: 'phone',
    path: phone.path,
    label: locationLabel(phone),
  };
  if (active === 'laptop') {
    return laptopDestination ?? (phone.path ? phoneDestination : null);
  }
  return phone.path ? phoneDestination : laptopDestination;
}

/** Resolves a drop point against folder rows, then against the current folder. */
export function destinationFor(x?: number, y?: number): DropDestination | null {
  if (x != null && y != null) {
    const zone = findDropZone(useDrag.getState().zones, x, y);
    if (zone) {
      return zone.destination;
    }
  }
  return activeDestination();
}

export interface DropResult {
  message: string;
  failed: number;
  kept: number;
}

/** Follows a laptop-side copy/move job and refreshes both browsers when it finishes. */
function trackJob(api: PalmApi, jobId: string) {
  const poll = () => {
    api
      .getJob(jobId)
      .then(job => {
        useJobs.getState().upsert(job);
        if (job.state === 'queued' || job.state === 'running') {
          setTimeout(poll, 700);
        } else {
          useBrowsers.getState().bumpRefresh();
        }
      })
      .catch(() => undefined);
  };
  poll();
}

/**
 * Performs the actual move/copy after the user confirms. Cross-device work goes through the
 * Kotlin transfer engine; same-device work stays native (local copy) or on the agent (job).
 */
export async function executeDrop(
  api: PalmApi | null,
  source: DropSource,
  destination: DropDestination,
  mode: 'copy' | 'move',
): Promise<DropResult> {
  if (destination.kind === 'laptop' && destination.writable === false) {
    throw new Error('That laptop folder is read-only.');
  }

  if (source.kind === 'laptop') {
    if (destination.kind === 'laptop') {
      if (!api) {
        throw new Error('Connect to the laptop first.');
      }
      await api.createJob({
        op: mode === 'move' ? 'move' : 'copy',
        root: source.root,
        items: source.entries.map(entry => ({ path: entry.path })),
        dest_root: destination.root,
        dest_dir: destination.path,
        conflict: 'rename',
      }).then(job => trackJob(api, job.job_id));
      return {
        message: `${mode === 'move' ? 'Moving' : 'Copying'} ${source.label}`,
        failed: 0,
        kept: 0,
      };
    }
    await native.transfersEnqueue(
      downloadSpec(source.root, source.entries, destination.path, mode, 'rename'),
    );
    return { message: `Sending ${source.label} to the phone`, failed: 0, kept: 0 };
  }

  if (source.kind === 'phone') {
    if (destination.kind === 'phone') {
      const result = await native.copyLocal(
        source.entries.map(entry => ({
          path: entry.path,
          name: entry.name,
          isDir: entry.kind === 'dir',
        })),
        destination.path,
        mode,
      );
      return {
        message:
          result.failed > 0
            ? `${result.copied} copied, ${result.failed} failed`
            : `${mode === 'move' ? 'Moved' : 'Copied'} ${source.label}`,
        failed: result.failed,
        kept: result.kept,
      };
    }
    await native.transfersEnqueue(
      uploadSpec(source.entries, destination.root, destination.path, mode, 'rename'),
    );
    return { message: `Sending ${source.label} to the laptop`, failed: 0, kept: 0 };
  }

  // Files dropped in from another app. We copied the bytes into app cache on intake; a Move
  // additionally deletes the source app's originals through the drag grant.
  const deleteOriginals = mode === 'move';
  if (destination.kind === 'phone') {
    const result = await native.copyLocal(
      source.items.map(item => ({ uri: item.uri, name: item.name })),
      destination.path,
      'copy',
    );
    useIncoming.getState().remove(source.handleId);
    let finish = { deleted: 0, kept: 0, failed: 0 };
    try {
      finish = await native.sourcesFinish(source.handleId, deleteOriginals);
    } catch {
      native.sourcesDiscard(source.handleId).catch(() => undefined);
    }
    const label = mode === 'move' && finish.kept === 0 ? 'Moved' : 'Copied';
    return {
      message:
        result.failed > 0
          ? `${result.copied} copied, ${result.failed} failed`
          : `${label} ${source.label}${
              deleteOriginals && finish.kept > 0
                ? ' (originals kept — that app did not allow deleting them)'
                : ''
            }`,
      failed: result.failed,
      kept: finish.kept,
    };
  }
  const batchId = await native.transfersEnqueue(
    incomingSpec(source.items, destination.root, destination.path, 'rename', 'drop'),
  );
  // Hold the batch (and its drag grant) until the transfer lands; a Move deletes the originals
  // then, a Copy just drops the cache.
  useIncoming.getState().linkBatch(batchId, source.handleId, deleteOriginals);
  return {
    message: `${deleteOriginals ? 'Moving' : 'Sending'} ${source.label} to the laptop`,
    failed: 0,
    kept: 0,
  };
}
