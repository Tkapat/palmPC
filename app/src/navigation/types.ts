export type RootStackParamList = {
  Tabs: undefined;
  Pair: undefined;
  ManualConnect: undefined;
  FileInfo: { root: string; path: string; name: string };
  TransferDetail: { id: string };
  Search: { root: string };
  Trash: undefined;
  Devices: undefined;
  Incoming: { handleId: string };
};

export type TabParamList = {
  Laptop: undefined;
  Phone: undefined;
  Transfers: undefined;
  Settings: undefined;
};
