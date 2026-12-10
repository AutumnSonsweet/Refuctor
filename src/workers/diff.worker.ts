/**
 * Diff worker: works out a big file's diff for the page's diff view (`ui/diff-data.ts`), which
 * takes a good part of a second on a slow phone, while the page goes on. Of the requests that
 * wait while it works, it answers only the newest: the view shows one file at a time.
 */
import { type DiffData, type DiffInput, diffData } from '../ui/diff-data.ts';

export interface DiffRequest {
  id: number;
  input: DiffInput;
}

export interface DiffReply {
  id: number;
  data: DiffData;
}

const reply = self.postMessage.bind(self) as (message: DiffReply) => void;

let newest: DiffRequest | undefined;

self.onmessage = (event: MessageEvent<DiffRequest>) => {
  if (!newest) setTimeout(answer);
  newest = event.data;
};

function answer(): void {
  const request = newest as DiffRequest;
  newest = undefined;
  reply({ id: request.id, data: diffData(request.input) });
}
