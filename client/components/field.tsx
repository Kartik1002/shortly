import { type ComponentProps, useId } from "react";

type Props = ComponentProps<"input"> & { label: string; hint?: string | undefined; errors?: string[] | undefined };

export function Field({ label, hint, errors, ...input }: Props) {
  const id = useId();
  const note = errors?.[0] ?? hint;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={errors ? true : undefined} aria-describedby={note ? `${id}-note` : undefined} {...input} />
      {note && <small id={`${id}-note`} className={errors ? "error" : "quiet"}>{note}</small>}
    </div>
  );
}
