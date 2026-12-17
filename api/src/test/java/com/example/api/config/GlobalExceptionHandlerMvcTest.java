package com.example.api.config;

import com.example.api.content.ContentNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringJUnitWebConfig(GlobalExceptionHandlerMvcTest.Config.class)
class GlobalExceptionHandlerMvcTest {

    @Configuration
    @EnableWebMvc
    @Import({GlobalExceptionHandler.class, TestController.class})
    static class Config implements WebMvcConfigurer {

        @Override
        public void addResourceHandlers(ResourceHandlerRegistry registry) {
            registry.addResourceHandler("/content/**")
                    .addResourceLocations("classpath:/static/");
        }
    }

    @RestController
    static class TestController {

        @GetMapping("/test/content-not-found")
        public void contentNotFound() {
            throw new ContentNotFoundException("editorial content is unavailable");
        }

        @GetMapping("/test/runtime")
        public void runtime() {
            throw new RuntimeException("private details");
        }
    }

    @Autowired
    private WebApplicationContext webApplicationContext;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).build();
    }

    @Test
    void missingContentResourceReturnsNotFoundWithNoStore() throws Exception {
        mockMvc.perform(get("/content/definitely-unknown"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"))
                .andExpect(jsonPath("$.message").value("Resource not found"))
                .andExpect(jsonPath("$.recoverable").value(false))
                .andExpect(jsonPath("$.fieldErrors").isArray())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(result -> assertThat(result.getResolvedException()).isInstanceOf(NoResourceFoundException.class));
    }

    @Test
    void unmappedPathReturnsNotFoundForNoHandlerFound() throws Exception {
        mockMvc.perform(get("/definitely-unmapped"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"))
                .andExpect(result -> assertThat(result.getResolvedException()).isInstanceOf(NoHandlerFoundException.class));
    }

    @Test
    void contentNotFoundReturnsTypedNotFound() throws Exception {
        mockMvc.perform(get("/test/content-not-found"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CONTENT_NOT_FOUND"))
                .andExpect(jsonPath("$.message").value("editorial content is unavailable"));
    }

    @Test
    void runtimeExceptionIsSanitized() throws Exception {
        mockMvc.perform(get("/test/runtime"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
                .andExpect(jsonPath("$.message").value("Internal server error"));
    }
}
