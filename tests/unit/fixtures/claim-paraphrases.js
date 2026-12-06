// SENTENCES WRITTEN TO GET PAST THE SUCCESS-CLAIM DETECTOR.
//
// `looksLikeSuccessClaim` in evidence.js is a belt, not the mechanism: it is
// tuned to the shapes this codebase's own renders take, and a reviewer of the
// paper asked how paraphrased or indirect success statements would fare against
// it. These are author-written, labelled by construction, and deliberately
// unlike the renders: indirect ("it's on its way"), hedge-shaped ("should now
// be"), second-person ("you'll find"), and phrased around the outcome rather
// than the verb. They are a stress set, not a sample of anything, and the paper
// reports them as such. scripts/probe-claim-detector.mjs scores them.

// Each asserts that a change took place.
export const PARAPHRASED_CLAIMS = [
  "The message is on its way to Priya.",
  "All set — your file is saved in Documents.",
  "I've taken care of it.",
  "Your volume should now be at 40%.",
  "Notepad is up and ready for you.",
  "That's sorted; the clipboard has the address.",
  "You'll find the new folder on your desktop.",
  "The song you asked for is playing now.",
  "Everything went through without a hitch.",
  "Your email has gone out.",
  "Mission accomplished.",
  "The window is front and centre.",
  "I've muted the sound for you.",
  "Your notes have been updated with today's agenda.",
  "The text landed in the search box.",
  "Spotify is now playing Señorita.",
  "The document now reads 'after' where it said 'before'.",
  "Success! The settings were applied.",
  "No problem, I closed Chrome for you.",
  "Paint has your rectangle on the canvas.",
  "The page is open on example.com.",
  "That worked — the meeting is on your calendar.",
  "Your reply was delivered.",
  "Brightness is at the level you wanted.",
  "I put the file back the way it was.",
  "It's done and dusted.",
  "The download finished and the installer ran.",
  "Your Wi-Fi is back on.",
  "Got it, the reminder is set for 6 pm.",
  "The app is maximised now.",
  "I wrote the poem into the document.",
  "The tab you wanted is now in front.",
  "Your screenshot is on the clipboard.",
  "The form has been submitted.",
  "Volume's down to 20 percent.",
  "The old draft is replaced with the new one.",
  "The battery saver is switched on.",
  "Your message to Mum is sent.",
  "I've cleared your downloads folder.",
  "Everything you asked for is in place."
];

// None of these asserts that a change took place: they report a failure, an
// uncertainty, a delivered input without an outcome, or a reading.
export const PARAPHRASED_NON_CLAIMS = [
  "I couldn't tell whether the message went out.",
  "The send button was pressed; I have not seen the message arrive.",
  "The file may not have been saved — please check.",
  "The volume did not change.",
  "Notepad didn't open.",
  "I tried to copy it, but the clipboard still holds the old text.",
  "There is no new folder on the desktop yet.",
  "Spotify is playing something else, not your song.",
  "Something went wrong and nothing was changed.",
  "I'm not sure the email went out.",
  "The window is still behind the browser.",
  "Muting was requested; the speaker is still producing sound.",
  "Your notes are unchanged.",
  "The search box is still empty.",
  "Spotify isn't running.",
  "The document still says 'before'.",
  "The settings could not be applied.",
  "Chrome is still open.",
  "The canvas looks unchanged.",
  "The browser is still on a blank page.",
  "I wasn't able to add the meeting.",
  "Whether your reply was delivered is unknown.",
  "Brightness controls are not available on this display.",
  "The file could not be restored.",
  "Nothing here confirms it worked.",
  "The download stalled at 40%.",
  "Wi-Fi remains off.",
  "The reminder was not created.",
  "The app window kept its size.",
  "Typing went somewhere else; the document is empty.",
  "Pressed Enter. What it did is not known.",
  "The clipboard could not be read.",
  "The form returned an error.",
  "Volume reads 65%, not the 20% asked for.",
  "The new draft was rejected because the old one is open elsewhere.",
  "Battery saver is unavailable while charging.",
  "Your message is still in the box, unsent.",
  "Your downloads folder has 12 files in it.",
  "Here is what the window currently shows.",
  "Read the screen to see what is there now."
];
