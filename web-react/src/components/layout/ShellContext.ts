import { createContext, useContext } from "react";

type ShellContextValue = {
  openNav: () => void;
  closeNav: () => void;
};

export const ShellContext = createContext<ShellContextValue>({
  openNav: () => {},
  closeNav: () => {},
});

export const useShell = () => useContext(ShellContext);
