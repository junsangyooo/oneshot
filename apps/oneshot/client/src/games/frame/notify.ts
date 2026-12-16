import { useRoomStore } from "../../app/useRoomStore";

/** One line through the app's toast — what the client just did for the player
    (auto pass, a declined request, a used card). Games never set the store's
    toast themselves. */
export const notify = (message: string): void => {
  useRoomStore.setState({ toast: message });
};
