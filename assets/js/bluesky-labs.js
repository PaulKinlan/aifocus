// Lab pages: show the "Discussion on Bluesky" block (see bluesky-discussion.js).
import { loadBlueskyDiscussion } from "./bluesky-discussion.js";

const box = document.querySelector("[data-bluesky-standalone]");
if (box) loadBlueskyDiscussion(box, box.dataset.post);
