"use client";

import { ActionForm, SelectField, SubmitButton, TextField } from "@/components/form";
import { STATUSES } from "./options";
import { saveContentAction } from "./actions";

export interface ContentRowView {
  id: string;
  kind: string;
  platform: string;
  title: string;
  status: string;
  productId: string | null;
  youtubeId: string | null;
  url: string | null;
  creatorId: string | null;
  editorId: string | null;
  publishedAt: string | null;
}

export function ContentForm({
  item,
  members,
  products,
  lockAssignments = false,
}: {
  item?: ContentRowView;
  members: Array<{ id: string; name: string }>;
  products: Array<{ id: string; name: string }>;
  /** Members cannot reassign creator, editor or product on existing content. */
  lockAssignments?: boolean;
}) {
  const memberOptions = members.map((m) => ({ value: m.id, label: m.name }));
  const locked = lockAssignments && item !== undefined;
  return (
    <ActionForm action={saveContentAction}>
      {item ? <input type="hidden" name="contentId" value={item.id} /> : null}
      <TextField
        name="title"
        label="Title"
        defaultValue={item?.title ?? ""}
        required
        maxLength={200}
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          name="kind"
          label="Access"
          options={[
            { value: "free", label: "Free" },
            { value: "premium", label: "Premium" },
          ]}
          defaultValue={item?.kind ?? "free"}
        />
        <SelectField
          name="platform"
          label="Where"
          options={[
            { value: "youtube", label: "YouTube" },
            { value: "premium_site", label: "Premium site" },
            { value: "class", label: "Live class" },
          ]}
          defaultValue={item?.platform ?? "youtube"}
        />
        <SelectField
          name="status"
          label="Stage"
          options={STATUSES}
          defaultValue={item?.status ?? "idea"}
        />
        <TextField
          name="publishedAt"
          label="Published on"
          type="date"
          defaultValue={item?.publishedAt?.slice(0, 10) ?? ""}
        />
        <SelectField
          name="creatorId"
          label="Creator"
          options={memberOptions}
          placeholder="Nobody yet"
          defaultValue={item?.creatorId ?? ""}
          disabled={locked}
        />
        <SelectField
          name="editorId"
          label="Editor"
          options={memberOptions}
          placeholder="Nobody yet"
          defaultValue={item?.editorId ?? ""}
          disabled={locked}
        />
      </div>
      <SelectField
        name="productId"
        label="Product (optional)"
        options={products.map((p) => ({ value: p.id, label: p.name }))}
        placeholder="Not tied to a product"
        defaultValue={item?.productId ?? ""}
        disabled={locked}
        {...(locked ? { hint: "Only partners can change the creator, editor or product." } : {})}
      />
      {locked ? (
        <>
          {/* Disabled controls are not submitted; send the unchanged values so the server can
              confirm nothing was reassigned. */}
          <input type="hidden" name="creatorId" value={item?.creatorId ?? ""} />
          <input type="hidden" name="editorId" value={item?.editorId ?? ""} />
          <input type="hidden" name="productId" value={item?.productId ?? ""} />
        </>
      ) : null}
      <TextField
        name="youtubeId"
        label="YouTube video id (optional)"
        defaultValue={item?.youtubeId ?? ""}
        hint="Lets the Studio metrics import match this video."
      />
      <TextField
        name="url"
        label="Link (optional)"
        type="url"
        defaultValue={item?.url ?? ""}
        placeholder="https://"
      />
      <SubmitButton>{item ? "Save content" : "Add content"}</SubmitButton>
    </ActionForm>
  );
}
