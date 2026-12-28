import { BOWLING_HOW_TO } from "./gameFeatures/strike-zone";
import { TURBO_HOW_TO } from "./gameFeatures/turbo-rush";
import { GALAXY_HOW_TO } from "./gameFeatures/galaxy";
import { BULLSEYE_HOW_TO } from "./gameFeatures/bullseye";
import { BASKETBALL_HOW_TO } from "./gameFeatures/fast-hoops";
import { PENALTY_HOW_TO } from "./gameFeatures/penalty-kings";
import { STORY_HOW_TO } from "./gameFeatures/story";

// Game-specific help is composed here for the shared dialog.
export const HOW_TO = { story: STORY_HOW_TO, game: BASKETBALL_HOW_TO, name: BASKETBALL_HOW_TO, bullseye: BULLSEYE_HOW_TO, galaxy: GALAXY_HOW_TO, turbo: TURBO_HOW_TO, bowling: BOWLING_HOW_TO, penalty: PENALTY_HOW_TO } as const;
