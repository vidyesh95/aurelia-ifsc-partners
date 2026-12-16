"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { ServiceError } from "@/lib/errors";
import {
  buildImportPlan,
  commitImportSlice,
  sliceSizeFor,
  type ImportKind,
  type ImportOptions,
  type ImportPlan,
} from "@/lib/services/imports";

const KINDS: readonly ImportKind[] = ["bank", "razorpay", "adsense", "studio"];

function readKind(formData: FormData): ImportKind {
  const kind = String(formData.get("kind") ?? "");
  if (!(KINDS as readonly string[]).includes(kind)) {
    throw new ServiceError(400, "Choose what you are importing");
  }
  return kind as ImportKind;
}

async function readPreviewInput(
  formData: FormData,
): Promise<{ kind: ImportKind; csv: string; options: ImportOptions }> {
  const kind = readKind(formData);
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    throw new ServiceError(400, "Choose a CSV file", { file: ["Choose a CSV file"] });
  }
  if (file.size > 1_000_000) {
    throw new ServiceError(
      400,
      "That file is over 1 MB. Split it and import the parts one at a time.",
      {
        file: ["Too large (max 1 MB)"],
      },
    );
  }
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  return {
    kind,
    csv: await file.text(),
    options: {
      filename: file.name,
      bankMapping: {
        date: text("map_date"),
        narration: text("map_narration"),
        debit: text("map_debit"),
        credit: text("map_credit"),
      },
      ...(text("studioDate") ? { studioDate: text("studioDate") } : {}),
      createMissingVideos: formData.get("createMissingVideos") === "on",
    },
  };
}

/**
 * What the preview returns: the whole plan including every normalized row. The browser holds the
 * rows (and the user's per-row edits) and sends them back one slice at a time.
 */
export interface PreviewData {
  plan: ImportPlan;
  filename: string;
  sliceSize: number;
}

export async function previewImportAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    const { kind, csv, options } = await readPreviewInput(formData);
    const plan = await buildImportPlan(ctx, kind, csv, options);
    const data: PreviewData = {
      plan,
      filename: options.filename ?? "import.csv",
      sliceSize: sliceSizeFor(kind),
    };
    return {
      data,
      message: `${plan.counts.toCreate} to import, ${plan.counts.duplicates} already imported`,
    };
  });
}

/**
 * Commit one slice. The form carries only this slice's rows (JSON), never the CSV. The wizard
 * calls this repeatedly; `first` is set on the first call so the file is recorded once.
 */
export async function commitImportSliceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    const kind = readKind(formData);
    let rows: unknown;
    try {
      rows = JSON.parse(String(formData.get("rows") ?? "[]"));
    } catch {
      throw new ServiceError(400, "Could not read the rows. Preview the file again.");
    }
    const text = (key: string) => String(formData.get(key) ?? "").trim();
    const rowCount = Number(formData.get("rowCount") ?? 0);
    const result = await commitImportSlice(ctx, {
      kind,
      rows,
      options: {
        ...(text("studioDate") ? { studioDate: text("studioDate") } : {}),
        createMissingVideos: formData.get("createMissingVideos") === "on",
      },
      ...(formData.get("first") === "1"
        ? {
            first: {
              filename: text("filename").slice(0, 200) || undefined,
              rowCount: Number.isSafeInteger(rowCount) && rowCount > 0 ? rowCount : 0,
            },
          }
        : {}),
    });
    return { data: result, revalidate: ["/finance", "/"] };
  });
}
