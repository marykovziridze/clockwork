import React from 'react';
import { Composition, registerRoot } from 'remotion';
import { Demo, FPS, WIDTH, HEIGHT, totalFrames } from './Demo.jsx';

const Root = () => <Composition id="Demo" component={Demo} durationInFrames={totalFrames} fps={FPS} width={WIDTH} height={HEIGHT} />;
registerRoot(Root);
