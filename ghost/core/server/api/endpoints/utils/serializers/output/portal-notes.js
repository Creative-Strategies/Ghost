function serialize(data, apiConfig, frame) {
  frame.response = { portal_notes: data };
}

module.exports = { read: serialize, retry: serialize };
