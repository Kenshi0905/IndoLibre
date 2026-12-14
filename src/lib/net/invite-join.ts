/**
 * Whether a `?room=` invite link joins its room as soon as the game is loaded, or opens the Multiplayer panel on the
 * invite's code and waits for the player to press Join.
 *
 * It waits when the driver's name is still the one the game made up and this browser was never asked for one
 * (settings/mp-name-prompt.ts `shouldAskMpName`): the panel asks as it opens, and the player joins under the name they
 * typed, not under "Swift Otter 12" with the question arriving once they are already in the room.
 *
 * It joins at once all the same:
 *   - on a league's broadcast feed, where nobody is there to answer;
 *   - in streamer mode, where the panel keeps an invite's code out of its field (it would be on stream), so there
 *     would be nothing to press Join on. The panel still asks once, in the room, as it did before.
 */
export function inviteJoinsAtOnce(view: { askName: boolean; streamer: boolean; broadcast: boolean }): boolean {
  return view.broadcast || view.streamer || !view.askName;
}
