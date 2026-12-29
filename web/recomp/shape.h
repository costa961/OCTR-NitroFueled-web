/* a picture that is not 16:9 (options.py, AFTER): settings[12] and [13] hold how much of the screen's width and height a
   16:9 picture in its middle takes, as the page draws the panels */
#pragma once
double sin(double),cos(double);
static inline float share(int k){uint32_t bits=settings[12+k];float f;__builtin_memcpy(&f,&bits,4);return f;}
/* a camera's angle from side to side, so that a narrower screen sees as much at its sides as a 16:9 one */
__attribute__((unused)) static V wider(V angle){float k=share(1),a=wasm_f32x4_extract_lane(angle,0);if(!(k<1)||!(a>0)||!(a<3))return angle;
    double x=a/2.,want=sin(x)/cos(x)/k;for(int i=0;i<8;++i){double c=cos(x);x-=(sin(x)/c-want)*c*c;}return wasm_f32x4_replace_lane(angle,0,(float)(2*x));}
/* a place on the screen (x, y) in the camera's part of it (left, right, bottom, top: +2bc): away from the middle as much as the panels are drawn towards it */
__attribute__((unused)) static void over_racer(uint64_t at,uint64_t camera){
    for(int i=0;i<2;++i){float *p=(float*)P(at+4*i),*side=(float*)P(camera+0x2bc+8*i),middle=(side[0]+side[1])/2;*p=middle+(*p-middle)/share(i);}}
