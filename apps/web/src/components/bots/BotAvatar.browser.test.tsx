import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { BotAvatar } from "./BotAvatar";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const BROKEN = "data:image/png;base64,AAAA";

function Row(props: { readonly imageUrl?: string }) {
  return (
    <div data-testid="row">
      <BotAvatar avatar="C" color="#6d28d9" imageUrl={props.imageUrl} />
      <span>CTO Assistant</span>
    </div>
  );
}

it("shows the bot's avatar image when it loads", async () => {
  await using screen = await render(<Row imageUrl={PNG} />);
  const row = screen.getByTestId("row");
  await expect.poll(() => row.element().querySelector("img")?.complete).toBe(true);
  const image = row.element().querySelector("img")!;
  expect(image.getAttribute("src")).toBe(PNG);
  expect(image.naturalWidth).toBe(1);
  expect(row.element().textContent).toBe("CTO Assistant");
});

it("falls back to the letter when the image fails, and without one", async () => {
  await using broken = await render(<Row imageUrl={BROKEN} />);
  const row = broken.getByTestId("row");
  await expect.poll(() => row.element().querySelector("img")).toBeNull();
  expect(row.element().textContent).toBe("CCTO Assistant");

  await using none = await render(<Row />);
  expect(none.getByTestId("row").element().querySelector("img")).toBeNull();
});
