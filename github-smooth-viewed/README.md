# GitHub Smooth Viewed

A Chrome extension for pull request reviews on GitHub. When you tick **Viewed** on a file in the "Files changed" tab, the extension:

1. Fades out the diff and shrinks the file to its header (about 0.2 s), and marks the file as viewed on GitHub.
2. Then scrolls, so the next unviewed file lands under the sticky toolbar (about 0.25 s).

Press **v** to do the same for the unviewed file at the top of the screen. The key does nothing while you type in a text box.

When no unviewed file is below, it scrolls up to the first unviewed file above. Unticking **Viewed** keeps the normal GitHub behavior. If your system has "reduce motion" on, the change is instant.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

## How it works

`content.js` listens for clicks on the Viewed control before GitHub does. It holds the click, animates the height and the scroll in one `requestAnimationFrame` loop, and then sends the click on to GitHub. It finds the controls by the classic `js-reviewed-checkbox` class, or by a toggle button labeled "Viewed" in the newer UI.
