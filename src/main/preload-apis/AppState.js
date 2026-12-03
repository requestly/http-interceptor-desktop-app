/* UTILS */
const IPC = require("./IPC");

// Invoke a function in main process to get a state value
const getState = async (stateName) => {
  return IPC.invokeEventInMain("get-state", stateName);
};

const STATE_MANAGEMENT = { getState };

module.exports = STATE_MANAGEMENT;
