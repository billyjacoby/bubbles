export interface Draft {
  text: string;
  failed: string[];
}

export type Drafts = Map<string, Draft>;
export const blankDraft: Draft = { text: "", failed: [] };

export function changeDraft(drafts: Drafts, guid: string, edit: (draft: Draft) => Draft): Drafts {
  const next = new Map(drafts);
  const draft = edit(next.get(guid) ?? blankDraft);
  if (draft.text || draft.failed.length) next.set(guid, draft);
  else next.delete(guid);
  return next;
}

export function restoreFailed(draft: Draft, body: string): Draft {
  return draft.text
    ? { ...draft, failed: [...draft.failed, body] }
    : { ...draft, text: body };
}

export function cycleFailed(draft: Draft): Draft {
  const [text, ...rest] = draft.failed;
  if (!text) return draft;
  return { text, failed: draft.text ? [...rest, draft.text] : rest };
}
