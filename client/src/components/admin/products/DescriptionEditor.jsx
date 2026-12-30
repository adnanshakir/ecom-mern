"use client";
import { useEditor, EditorContent } from "@tiptap/react";
import { sanitizeDescription } from "@/lib/productDescription";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Italic,
  Underline,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Undo2,
  Redo2,
  RemoveFormatting,
  Pilcrow,
  Link as LinkIcon,
} from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";

export default function DescriptionEditor({ value, onChange }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: false, HTMLAttributes: { target: null, rel: null } },
      }),
    ],
    immediatelyRender: false,
    content: sanitizeDescription(value),
    editorProps: {
      transformPastedHTML: sanitizeDescription,
      attributes: {
        role: "textbox",
        "aria-label": "Description",
        "aria-multiline": "true",
        class:
          "min-h-28 rounded p-3 outline-offset-2 [&_h2]:text-lg [&_h3]:font-semibold [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-6 [&_a]:underline",
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });
  useEffect(() => {
    if (editor && value !== editor.getHTML() && !(editor.isEmpty && !value))
      editor.commands.setContent(sanitizeDescription(value), { emitUpdate: false });
  }, [editor, value]);
  if (!editor) return <p role="status">Loading description editor…</p>;
  function link(chain) {
    const href = window.prompt("Link URL", editor.getAttributes("link").href || "https://");
    if (href === null) return;
    if (!href) return chain.extendMarkRange("link").unsetLink().run();
    if (!/^(https?:\/\/|mailto:|\/(?!\/))/i.test(href))
      return toast.error("Enter an HTTP, HTTPS, email or internal link.");
    chain.extendMarkRange("link").setLink({ href }).run();
  }
  const controls = [
    ["Paragraph", Pilcrow, (c) => c.setParagraph().run()],
    ["Heading 2", Heading2, (c) => c.toggleHeading({ level: 2 }).run()],
    ["Heading 3", Heading3, (c) => c.toggleHeading({ level: 3 }).run()],
    ["Bold", Bold, (c) => c.toggleBold().run()],
    ["Italic", Italic, (c) => c.toggleItalic().run()],
    ["Underline", Underline, (c) => c.toggleUnderline().run()],
    ["Bullet list", List, (c) => c.toggleBulletList().run()],
    ["Numbered list", ListOrdered, (c) => c.toggleOrderedList().run()],
    ["Link", LinkIcon, link],
    ["Undo", Undo2, (c) => c.undo().run()],
    ["Redo", Redo2, (c) => c.redo().run()],
    ["Clear formatting", RemoveFormatting, (c) => c.clearNodes().unsetAllMarks().run()],
  ];
  return (
    <div className="rounded-md border">
      <div
        role="group"
        aria-label="Description formatting"
        className="flex flex-wrap gap-1 border-b p-1"
      >
        {controls.map(([label, Icon, apply]) => (
          <button
            type="button"
            key={label}
            title={label}
            aria-label={label}
            className="grid size-10 place-items-center rounded hover:bg-muted sm:size-8"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => apply(editor.chain().focus())}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
