// Standalone QA entry only: no pairing, sockets or real conversation data.
import React from 'react';
import { AppRegistry, StyleSheet, View } from 'react-native';
import { ImagePreview } from '../../src/components/ConversationMarkdown';
const uri =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAC/ElEQVR4nO3VsW0CARBFQQ5dC5YIoQNKuNBlUBpluBunltyEU5MfWp3eTAGrnzztcr1vJ6g6Tw+ASQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASFt3vPXx9djx2n+/n883XSbOByBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0pbrfZveAGN8ANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZC2Tg84qu+f6QWvbpfpBcfkA5AmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkCYA0AZAmANIEQJoASBMAaQIgTQCkrdMDjup2mV7AHnwA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgDQBkCYA0gRAmgBIEwBpAiBNAKQJgLQ/YBAIXqSws50AAAAASUVORK5CYII=';
const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center' },
});
function Fixture() {
  return (
    <View style={styles.root}>
      <ImagePreview
        state={{ uri, mimeType: 'image/png' }}
        onError={() => {
          throw new Error('synthetic image load failed');
        }}
      />
    </View>
  );
}
AppRegistry.registerComponent('AnywhereMobile', () => Fixture);
