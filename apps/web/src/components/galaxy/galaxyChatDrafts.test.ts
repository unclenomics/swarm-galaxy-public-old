import { beforeEach, describe, expect, it } from "vite-plus/test";

import { updateGalaxyChatDraft, useGalaxyChatDrafts } from "./galaxyChatDrafts";

const image = {
  type: "image",
  id: "shot",
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 3,
  dataUrl: "data:image/png;base64,AAAA",
} as const;
const drafts = () => useGalaxyChatDrafts.getState().drafts;
const saved = () =>
  useGalaxyChatDrafts.persist.getOptions().partialize!(useGalaxyChatDrafts.getState());

beforeEach(() => useGalaxyChatDrafts.setState({ drafts: {} }));

describe("Galaxy chat drafts", () => {
  it("keeps each chat's text and screenshots, and drops a draft once nothing is left in it", () => {
    updateGalaxyChatDraft("harbor", () => ({ text: "one" }));
    updateGalaxyChatDraft("harbor", ({ images }) => ({ images: [...images, image] }));
    updateGalaxyChatDraft("forest", () => ({ text: "two" }));
    expect(drafts().harbor).toMatchObject({ text: "one", images: [image] });
    updateGalaxyChatDraft("harbor", () => ({ text: "", images: [] }));
    expect(Object.keys(drafts())).toEqual(["forest"]);
  });

  it("saves the text of the latest drafts and leaves out screenshots and sends", () => {
    for (let index = 0; index < 60; index++) {
      updateGalaxyChatDraft(`chat-${index}`, () => ({ text: `text ${index}`, images: [image] }));
    }
    updateGalaxyChatDraft("only-image", () => ({ images: [image], sending: true }));
    const { text } = saved() as { text: Record<string, string> };
    expect(Object.keys(text)).toHaveLength(50);
    expect(text["chat-59"]).toBe("text 59");
    expect(JSON.stringify(text)).not.toContain("base64");
  });

  it("restores saved text and ignores anything it does not recognise", () => {
    const { merge } = useGalaxyChatDrafts.persist.getOptions();
    const restore = (value: unknown) => merge!(value, useGalaxyChatDrafts.getState()).drafts;
    expect(restore({ text: { harbor: "back again", broken: 4 } })).toEqual({
      harbor: { text: "back again", images: [], selection: null, sending: false },
    });
    expect(restore(undefined)).toEqual({});
    expect(restore({ text: "nonsense" })).toEqual({});
  });
});
